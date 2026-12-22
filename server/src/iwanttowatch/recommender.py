"""Taste scoring: predicting how much a user will like films they haven't seen.

Every film becomes a sparse vector of what it is made of: genres, TMDb keywords,
directors, writers, lead cast, original language, and decade, weighted by how rare
each feature is. Labels are the user's own ratings as percentiles of how they rate,
so a generous and a harsh rater are comparable (Criticker-style). Three signals
score a candidate:

- neighbours: the similarity-weighted average label of the user's most similar
  rated films, which explains itself ("like X, which you rated highly");
- ridge regression over the features, which learns preferences such as a director
  or a disliked theme;
- a quality prior: the film's IMDb rating (or TMDb's, without one) judged within its
  own language, so a well-loved regional film with few votes isn't treated as obscure.

Cross-validation on the user's ratings picks how to blend the three and calibrates
the blend, so a match of 80% means "likely in the top 20% of what you've rated".
When the user gives their birth year, films from before it lose a little match,
unless the user has liked films that old.
"""

import math
import random
from collections import Counter, defaultdict
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from statistics import median

import numpy as np
from numpy.typing import NDArray

from iwanttowatch.models import Title
from iwanttowatch.tags import BY_ID, CATEGORY, Tag

Floats = NDArray[np.float64]

MAX_FEATURES = 2000
FEATURE_WEIGHTS = {
    "genre": 1.0,
    "keyword": 1.0,
    "director": 1.5,
    "writer": 1.0,
    "cast": 1.0,
    "language": 1.0,
    "decade": 0.5,
}
NEIGHBOURS = 20
# Pulls predictions from few or weak neighbours towards the user's average.
NEIGHBOUR_SHRINK = 1.0
RIDGE_ALPHA = 1.0
BASELINE_WEIGHT = 5.0
# How many films of a language must be in the pool before its vote norms count as
# much as those of all films together.
LANGUAGE_NORM_FILMS = 5
# Films from before the user was born appeal to fewer people: they lose up to
# Films from before the user's birth year lose up to ERA_PENALTY of match, growing
# over ERA_PENALTY_YEARS. Films from before their birth year that the user liked,
# released within ERA_WINDOW years of the candidate, shrink it: ERA_LIKED_HALF of
# them halve it. Liking late-80s films says little about films from 1960.
ERA_PENALTY = 0.15
ERA_PENALTY_YEARS = 20
REMAKE_PENALTY = 0.08
DIVERGENT_WEIGHT_BOOST = 1.25
OUTLIER_DAMPEN_WEIGHT = 0.4
TAG_FEATURE_BONUS = 0.04
ERA_WINDOW = 10
ERA_LIKED_HALF = 3
# Share of a film's match taken from the configured LLM's predicted rating, on the
# labels' reaction scale, when it gave one. The LLM reads what the user said they liked
# or disliked about films, which the features here can't see. Chosen with
# `iwanttowatch eval-llm` on nine samples of 30 held-out ratings from one real user's
# 800-film history (2026-12-16, Gemini Flash-Lite). Average Spearman: 0.44 for the
# recommender alone, 0.28 for the LLM alone, 0.45 at 0.25, 0.42 at 0.5, 0.37 at 0.75.
# 0.25 also had the lowest error and fell least below the recommender on its worst
# sample (by 0.09, against 0.15 at 0.5).
AI_WEIGHT = 0.25
# Family-positive signals for child profiles: keywords, genres, and parents'
# "Great with family" tags.
FAMILY_KEYWORDS = frozenset(
    {
        "friendship",
        "courage",
        "kindness",
        "compassion",
        "teamwork",
        "coming of age",
        "curiosity",
        "imagination",
        "perseverance",
        "animals",
        "animal friendship",
        "magic",
        "fairy tale",
        "heartwarming",
        "feel-good",
        "family",
        "family relationships",
        "parent child relationship",
        "sibling relationship",
    }
)
FAMILY_GENRES = frozenset({"Family", "Animation"})
FAMILY_KEYWORD_BONUS = 0.04
FAMILY_GENRE_BONUS = 0.03
FAMILY_TAG_BONUS = 0.06
FOLDS = 5
MIN_RATINGS_FOR_CV = 15
# (neighbours, ridge, quality) weights tried by cross-validation.
BLENDS = [(1, 0, 0), (0, 1, 0), (0.5, 0.5, 0), (0.4, 0.4, 0.2), (0.3, 0.3, 0.4), (0.2, 0.2, 0.6)]
COLD_START_BLEND = (0.3, 0.3, 0.4)
MAX_REASONS = 2
DIVERSIFY_TOP = 200
# How much diversity re-ranking trades score for variety (1 = none).
DIVERSITY_LAMBDA = 0.8
PERSON_VERBS = {"director": "directed by", "writer": "written by", "cast": "starring"}


@dataclass(frozen=True)
class Label:
    tmdb_id: int
    # Percentile among the user's ratings, 0–1.
    value: float
    # 1 for ratings; less for implicit signals such as a favourite or a watch.
    weight: float = 1.0
    explicit: bool = True


@dataclass(frozen=True)
class Scored:
    tmdb_id: int
    # Calibrated predicted percentile, 0–1: the match percentage divided by 100.
    score: float
    reasons: list[str] = field(default_factory=list)


# How a typical person spreads ratings over 1–10 (roughly IMDb's), standing in for
# the user's own spread until they have rated enough films. Without it, a new user
# who loved all seven films they rated would have them all at the 50th percentile.
TYPICAL_RATINGS = {
    1: 0.01, 2: 0.01, 3: 0.02, 4: 0.04, 5: 0.07, 6: 0.13, 7: 0.22, 8: 0.25, 9: 0.15, 10: 0.10
}  # fmt: skip
TYPICAL_WEIGHT = 20


def percentiles(ratings: dict[int, float]) -> dict[int, float]:
    """Each rating's percentile among the user's ratings (ties count half), blended
    with a typical rater's spread worth TYPICAL_WEIGHT ratings."""
    values = list(ratings.values())
    return {i: percentile_of(values, r) for i, r in ratings.items()}


def percentile_of(ratings: Collection[float], rating: float) -> float:
    """Where a rating would sit among the user's ratings, as `percentiles` places them."""
    values = np.array(list(ratings), dtype=np.float64)
    own = (values < rating).sum() + 0.5 * (values == rating).sum()
    typical = sum(
        w if v < rating else w / 2 if v == rating else 0.0 for v, w in TYPICAL_RATINGS.items()
    )
    return float((own + TYPICAL_WEIGHT * typical) / (len(values) + TYPICAL_WEIGHT))


def _features(title: Title) -> dict[str, str]:
    """Feature key → how to name it in a reason."""
    found = {f"genre:{g}": g for g in title.genres}
    found |= {f"keyword:{k}": k for k in title.keywords[:25]}
    for kind, people in (
        ("director", title.directors[:2]),
        ("writer", title.writers[:3]),
        ("cast", title.cast[:5]),
    ):
        found |= {f"{kind}:{p['id']}": p["name"] for p in people}
    found[f"language:{title.original_language}"] = title.original_language
    if title.year:
        found[f"decade:{title.year // 10 * 10}"] = f"{title.year // 10 * 10}s"
    return found


class Vectors:
    """TF-IDF vectors of films over the features at least two of them share."""

    def __init__(self, titles: Sequence[Title]) -> None:
        found = [_features(t) for t in titles]
        counts = Counter(key for f in found for key in f)
        vocab = [key for key, n in counts.most_common() if n >= 2][:MAX_FEATURES]
        self.index = {key: i for i, key in enumerate(vocab)}
        self.vocab = vocab
        self.names = {key: name for f in found for key, name in f.items() if key in self.index}
        self.rows = {t.tmdb_id: row for row, t in enumerate(titles)}
        n = len(titles)
        idf = np.array([math.log((n + 1) / (counts[k] + 1)) + 1 for k in vocab])
        weight = np.array([FEATURE_WEIGHTS[k.split(":")[0]] for k in vocab])
        matrix = np.zeros((n, len(vocab)), dtype=np.float32)
        for row, f in enumerate(found):
            for key in f:
                if (column := self.index.get(key)) is not None:
                    matrix[row, column] = 1
        matrix *= (idf * weight).astype(np.float32)
        norms = np.linalg.norm(matrix, axis=1, keepdims=True)
        self.matrix = matrix / np.where(norms > 0, norms, 1)


def _votes(title: Title) -> tuple[float, int] | None:
    """A film's average vote and vote count: IMDb's when known, as far more people vote
    there, otherwise TMDb's."""
    if title.imdb_votes and title.imdb_rating is not None:
        return title.imdb_rating, title.imdb_votes
    if title.vote_count and title.vote_average is not None:
        return title.vote_average, title.vote_count
    return None


def _vote_norms(votes: Sequence[tuple[float, int]]) -> tuple[float, float]:
    """The mean average vote and median vote count of some films."""
    if not votes:
        return 6.0, 1.0
    return sum(a for a, _ in votes) / len(votes), median(n for _, n in votes)


def _quality(titles: Sequence[Title]) -> Floats:
    """Each film's percentile by Bayesian-averaged vote, within its own language."""
    by_language: dict[str, list[Title]] = defaultdict(list)
    for t in titles:
        by_language[t.original_language].append(t)
    known = {t.tmdb_id: v for t in titles if (v := _votes(t)) is not None}
    overall_mean, overall_votes = _vote_norms(list(known.values()))
    averages: dict[int, float] = {}
    for group in by_language.values():
        voted = [known[t.tmdb_id] for t in group if t.tmdb_id in known]
        # A language's own norms take over as more of its films are in the pool;
        # a film alone in its language would otherwise be averaged with itself.
        own = len(voted) / (len(voted) + LANGUAGE_NORM_FILMS)
        language_mean, language_votes = _vote_norms(voted)
        mean_vote = own * language_mean + (1 - own) * overall_mean
        # Vote counts span orders of magnitude between languages, so blend their logs.
        prior_votes = math.exp(own * math.log(language_votes) + (1 - own) * math.log(overall_votes))
        for t in group:
            average, votes = known.get(t.tmdb_id, (0.0, 0))
            averages[t.tmdb_id] = (votes * average + prior_votes * mean_vote) / (
                votes + prior_votes or 1
            )
    values = np.array([averages[t.tmdb_id] for t in titles])
    return (_ranks(values) + 0.5) / len(titles)


@dataclass
class _Prediction:
    neighbours: Floats
    ridge: Floats
    # Per target: indices into the training labels of its nearest rated films.
    nearest: NDArray[np.intp]
    similarity: Floats
    coef: Floats


def _predict(vectors: Vectors, train: Sequence[Label], targets: Sequence[int]) -> _Prediction:
    rows = np.array([vectors.rows[label.tmdb_id] for label in train])
    x_train = vectors.matrix[rows].astype(np.float64)
    x_target = vectors.matrix[[vectors.rows[i] for i in targets]].astype(np.float64)
    y = np.array([label.value for label in train])
    w = np.array([label.weight for label in train])
    # Where films unlike anything rated start: the user's average, pulled toward the
    # middle while they have few labels. Otherwise someone who has only rated
    # favourites would see every film start out as a favourite.
    mean = float((w @ y + BASELINE_WEIGHT * 0.5) / (w.sum() + BASELINE_WEIGHT))

    similarity = x_target @ x_train.T
    k = min(NEIGHBOURS, len(train))
    nearest = np.argpartition(-similarity, k - 1, axis=1)[:, :k]
    strength = np.take_along_axis(similarity, nearest, axis=1).clip(min=0) * w[nearest]
    neighbours = ((strength * y[nearest]).sum(axis=1) + NEIGHBOUR_SHRINK * mean) / (
        strength.sum(axis=1) + NEIGHBOUR_SHRINK
    )

    # Weighted ridge regression; solved in whichever of the primal (features) or
    # dual (ratings) form is smaller.
    centred = y - mean
    if len(train) < x_train.shape[1]:
        gram = (x_train @ x_train.T) * w[:, None] + RIDGE_ALPHA * np.eye(len(train))
        coef = x_train.T @ np.linalg.solve(gram, w * centred)
    else:
        weighted = x_train * w[:, None]
        system = x_train.T @ weighted + RIDGE_ALPHA * np.eye(x_train.shape[1])
        coef = np.linalg.solve(system, weighted.T @ centred)
    ridge = mean + x_target @ coef
    return _Prediction(neighbours, ridge, nearest, similarity, coef)


def _choose_blend(
    vectors: Vectors, labels: Sequence[Label], quality: Floats
) -> tuple[tuple[float, float, float], tuple[float, float]]:
    """Blend weights and linear calibration chosen by cross-validation on the ratings."""
    explicit = [label for label in labels if label.explicit]
    if len(explicit) < MIN_RATINGS_FOR_CV:
        return COLD_START_BLEND, (0.0, 1.0)
    order = list(explicit)
    random.Random(0).shuffle(order)
    actual: list[float] = []
    parts: list[Floats] = []
    for fold in range(FOLDS):
        held_out = order[fold::FOLDS]
        held_ids = {label.tmdb_id for label in held_out}
        train = [label for label in labels if label.tmdb_id not in held_ids]
        targets = [label.tmdb_id for label in held_out]
        p = _predict(vectors, train, targets)
        q = quality[[vectors.rows[i] for i in targets]]
        parts.append(np.column_stack([p.neighbours, p.ridge, q]))
        actual.extend(label.value for label in held_out)
    components, truth = np.vstack(parts), np.array(actual)
    blend = max(BLENDS, key=lambda b: spearman(components @ np.array(b), truth))
    predicted = components @ np.array(blend)
    slope, intercept = np.polyfit(predicted, truth, 1) if predicted.std() > 0 else (1.0, 0.0)
    if slope <= 0:
        return blend, (0.0, 1.0)
    return blend, (float(intercept), float(slope))


def score(
    titles: dict[int, Title],
    labels: Sequence[Label],
    candidates: Sequence[int],
    birth_year: int | None = None,
    ai: Mapping[int, float] = {},  # noqa: B006 (read-only)
    child: bool = False,
    family_picks: Collection[int] = (),
    favorite_people: Collection[int] = (),
    only_candidates: Collection[int] | None = None,
    dampened_outliers: Collection[int] = (),
    feature_adjustments: Mapping[str, float] = {},  # noqa: B006 (read-only)
    rated_tags: Mapping[int, Collection[str]] = {},  # noqa: B006 (read-only)
) -> list[Scored]:
    """Score candidates for a user, most promising first, diversified at the top. `ai`
    holds the LLM's predictions on the same scale as the labels.

    When `only_candidates` is given, `candidates` still defines the full scoring pool
    (IDF vocabulary and language quality percentiles), while predictions, reasons, and
    adjustments are computed only for `only_candidates` without full-feed diversification.
    """
    labels = [label for label in labels if label.tmdb_id in titles]
    candidates = [i for i in dict.fromkeys(candidates) if i in titles]
    if not candidates:
        return []
    pool = [titles[i] for i in dict.fromkeys([*(label.tmdb_id for label in labels), *candidates])]
    target_set = set(only_candidates) if only_candidates is not None else None
    scored_candidates = (
        [i for i in candidates if i in target_set] if target_set is not None else candidates
    )
    if not scored_candidates:
        return []
    vectors = Vectors(pool)
    quality = _quality(pool)
    weighted_labels = _weight_divergent_labels(vectors, labels, quality, dampened_outliers)
    candidate_quality = quality[[vectors.rows[i] for i in scored_candidates]]
    # Applied after the LLM's share is blended in, which knows nothing of either.
    adjust = (
        (_family_bonus(titles, scored_candidates, family_picks) if child else 0.0)
        + _favorite_person_bonus(titles, scored_candidates, favorite_people)
        + _feature_adjustment_bonus(vectors, scored_candidates, feature_adjustments)
        + _tag_feature_bonus(vectors, weighted_labels, scored_candidates, rated_tags)
        - _era_penalty(titles, weighted_labels, scored_candidates, birth_year)
        - _remake_penalty(titles, weighted_labels, scored_candidates)
    )
    weight = np.array([AI_WEIGHT if i in ai else 0.0 for i in scored_candidates])
    predicted = np.array([ai.get(i, 0.0) for i in scored_candidates])
    family = (
        _family_reasons(titles, scored_candidates, family_picks)
        if child
        else [[] for _ in scored_candidates]
    )
    if not weighted_labels:
        own = candidate_quality
        scores = np.clip((1 - weight) * own + weight * predicted + adjust, 0.01, 0.99)
        order = [int(i) for i in np.argsort(-scores, kind="stable")]
        return [
            Scored(scored_candidates[i], float(scores[i]), family[i][:MAX_REASONS]) for i in order
        ]

    blend, (intercept, slope) = _choose_blend(vectors, weighted_labels, quality)
    p = _predict(vectors, weighted_labels, scored_candidates)
    blended = np.column_stack([p.neighbours, p.ridge, candidate_quality]) @ np.array(blend)
    own = intercept + slope * blended
    scores = np.clip((1 - weight) * own + weight * predicted + adjust, 0.01, 0.99)
    reasons = [
        [*family[i], *own][:MAX_REASONS]
        for i, own in enumerate(
            _reasons(vectors, weighted_labels, titles, scored_candidates, p, favorite_people)
        )
    ]
    order = (
        list(range(len(scored_candidates)))
        if target_set is not None and len(scored_candidates) <= 1
        else _diversify(vectors, scored_candidates, scores)
    )
    return [Scored(scored_candidates[i], float(scores[i]), reasons[i]) for i in order]


FAVORITE_PERSON_BONUS = 0.05


def _favorite_person_bonus(
    titles: dict[int, Title], candidates: Sequence[int], favorite_people: Collection[int]
) -> Floats:
    """Extra match for films featuring the user's explicitly favorited directors and stars."""
    if not favorite_people:
        return np.zeros(len(candidates))
    out = np.zeros(len(candidates))
    fav_set = set(favorite_people)
    for n, tmdb_id in enumerate(candidates):
        t = titles.get(tmdb_id)
        if not t:
            continue
        pids = {p["id"] for p in t.directors if isinstance(p, dict) and "id" in p}
        pids |= {p["id"] for p in t.cast[:5] if isinstance(p, dict) and "id" in p}
        if pids & fav_set:
            out[n] = FAVORITE_PERSON_BONUS
    return out


def _family_bonus(
    titles: dict[int, Title], candidates: Sequence[int], family_picks: Collection[int]
) -> Floats:
    """Extra match on child profiles for family-positive keywords, genres, and parent tags."""
    out = np.zeros(len(candidates))
    for n, tmdb_id in enumerate(candidates):
        t = titles[tmdb_id]
        keywords = sum(1 for k in t.keywords if k.lower() in FAMILY_KEYWORDS)
        genre = bool(FAMILY_GENRES & set(t.genres))
        tagged = tmdb_id in family_picks
        out[n] = (
            min(keywords, 2) * FAMILY_KEYWORD_BONUS
            + (FAMILY_GENRE_BONUS if genre else 0.0)
            + (FAMILY_TAG_BONUS if tagged else 0.0)
        )
    return out


def _family_reasons(
    titles: dict[int, Title], candidates: Sequence[int], family_picks: Collection[int]
) -> list[list[str]]:
    out: list[list[str]] = []
    for tmdb_id in candidates:
        reasons: list[str] = []
        if tmdb_id in family_picks:
            reasons.append("Tagged Great with family")
        matched = [k for k in titles[tmdb_id].keywords if k.lower() in FAMILY_KEYWORDS][:2]
        if matched:
            reasons.append(f"Themes of {' and '.join(matched)}")
        out.append(reasons)
    return out


def _era_penalty(
    titles: dict[int, Title],
    labels: Sequence[Label],
    candidates: Sequence[int],
    birth_year: int | None,
) -> Floats:
    """How much match each candidate loses for being from before the user was born:
    more the older it is, and less the more films from around then the user liked."""
    if birth_year is None:
        return np.zeros(len(candidates))
    liked_years = np.array(
        [
            year
            for label in labels
            if label.explicit
            and label.value >= 0.6
            and (year := titles[label.tmdb_id].year) is not None
            and year < birth_year
        ],
        dtype=np.float64,
    )
    out = np.zeros(len(candidates))
    for n, tmdb_id in enumerate(candidates):
        year = titles[tmdb_id].year
        if year is None or year >= birth_year:
            continue
        nearby = int(np.sum(np.abs(liked_years - year) <= ERA_WINDOW))
        age = min(1.0, (birth_year - year) / ERA_PENALTY_YEARS)
        out[n] = ERA_PENALTY * age * ERA_LIKED_HALF / (ERA_LIKED_HALF + nearby)
    return out


def _weight_divergent_labels(
    vectors: Vectors,
    labels: Sequence[Label],
    quality: Floats,
    dampened_outliers: Collection[int] = (),
) -> list[Label]:
    """Give explicit ratings that diverge strongly from consensus a modest weight boost
    so the user's distinctive taste signals shape recommendations more strongly — unless
    the user marked the film as an outlier, in which case dampen its weight."""
    dampened = set(dampened_outliers)
    out: list[Label] = []
    for label in labels:
        if label.explicit and label.tmdb_id in dampened:
            out.append(
                Label(
                    tmdb_id=label.tmdb_id,
                    value=label.value,
                    weight=label.weight * OUTLIER_DAMPEN_WEIGHT,
                    explicit=label.explicit,
                )
            )
            continue
        if label.explicit and label.tmdb_id in vectors.rows:
            q = float(quality[vectors.rows[label.tmdb_id]])
            if abs(label.value - q) >= 0.25:
                out.append(
                    Label(
                        tmdb_id=label.tmdb_id,
                        value=label.value,
                        weight=label.weight * DIVERGENT_WEIGHT_BOOST,
                        explicit=label.explicit,
                    )
                )
                continue
        out.append(label)
    return out


def _feature_adjustment_bonus(
    vectors: Vectors,
    candidates: Sequence[int],
    feature_adjustments: Mapping[str, float],
) -> Floats:
    """Apply explicit per-feature adjustments confirmed in the clash playground."""
    if not feature_adjustments or not vectors.vocab:
        return np.zeros(len(candidates))
    weights = np.zeros(len(vectors.vocab), dtype=np.float64)
    for key, delta in feature_adjustments.items():
        if (col := vectors.index.get(key)) is not None:
            weights[col] = delta
    if not np.any(weights):
        return np.zeros(len(candidates))
    rows = np.array([vectors.rows[i] for i in candidates])
    active = (vectors.matrix[rows] > 0).astype(np.float64)
    out: Floats = np.clip(active @ weights, -0.12, 0.12)
    return out


def _tag_routed_vector(vectors: Vectors, film_vec: Floats, tag: Tag) -> Floats:
    """Extract the slice of a film's TF-IDF vector that a rating tag describes.

    Performance tags route to cast features, story tags to writers (falling back to
    directors) plus matching story genres/keywords, craft tags to directors plus matching
    genres/keywords, and feel tags to matching genres/keywords. Falls back to the full
    film vector only when none of the targeted features exist in the vocabulary.
    """
    active_cols = np.flatnonzero(film_vec > 0)
    if len(active_cols) == 0:
        return np.zeros_like(film_vec)

    cat = CATEGORY.get(tag.id)
    tag_genres = {f"genre:{g}" for g in tag.genres}
    tag_keywords = tag.keywords

    def matches_meta(key: str) -> bool:
        if key in tag_genres:
            return True
        return key.startswith("keyword:") and key[8:].lower() in tag_keywords

    routed: list[int] = []
    if cat == "performances":
        routed = [
            int(c)
            for c in active_cols
            if vectors.vocab[c].startswith("cast:") or matches_meta(vectors.vocab[c])
        ]
    elif cat == "story":
        writers = [int(c) for c in active_cols if vectors.vocab[c].startswith("writer:")]
        people = writers or [
            int(c) for c in active_cols if vectors.vocab[c].startswith("director:")
        ]
        meta = [int(c) for c in active_cols if matches_meta(vectors.vocab[c])]
        routed = people + meta
    elif cat == "craft":
        routed = [
            int(c)
            for c in active_cols
            if vectors.vocab[c].startswith("director:") or matches_meta(vectors.vocab[c])
        ]
    elif cat == "feel":
        routed = [int(c) for c in active_cols if matches_meta(vectors.vocab[c])]
        if not routed:
            routed = [
                int(c) for c in active_cols if vectors.vocab[c].startswith(("genre:", "keyword:"))
            ]

    if routed:
        out = np.zeros_like(film_vec)
        out[routed] = film_vec[routed]
        return out
    return film_vec.copy()


def _tag_feature_bonus(
    vectors: Vectors,
    labels: Sequence[Label],
    candidates: Sequence[int],
    rated_tags: Mapping[int, Collection[str]],
) -> Floats:
    """Nudge candidates whose features align with positive vs. negative RatingTags.

    Each tag routes its +1 / -1 signal to the slice of the rated film's feature vector
    it actually describes (cast for performances, writers for story, directors for craft,
    matching genres/keywords for feel), so mixed positive and negative tags on the same
    film reinforce their respective features instead of canceling each other out.
    """
    if not rated_tags or not vectors.vocab:
        return np.zeros(len(candidates))
    profile = np.zeros(len(vectors.vocab), dtype=np.float64)
    used = 0
    for label in labels:
        tags = rated_tags.get(label.tmdb_id)
        if not tags or label.tmdb_id not in vectors.rows:
            continue
        film_vec = vectors.matrix[vectors.rows[label.tmdb_id]].astype(np.float64)
        for tag_id in tags:
            if (tag := BY_ID.get(tag_id)) is None:
                continue
            routed = _tag_routed_vector(vectors, film_vec, tag)
            routed_norm = float(np.linalg.norm(routed))
            if routed_norm == 0.0:
                continue
            sign = 1.0 if tag.positive else -1.0
            profile += sign * (routed / routed_norm)
            used += 1
    norm = float(np.linalg.norm(profile))
    if used < 2 or norm == 0.0:
        return np.zeros(len(candidates))
    profile /= norm
    rows = np.array([vectors.rows[i] for i in candidates])
    sim = vectors.matrix[rows].astype(np.float64) @ profile
    out: Floats = np.clip(sim * TAG_FEATURE_BONUS, -0.06, 0.06)
    return out


def _remake_penalty(
    titles: dict[int, Title], labels: Sequence[Label], candidates: Sequence[int]
) -> Floats:
    """Slightly penalize remakes of films the user has already watched unless the user
    has shown a preference for remakes."""
    seen_titles: dict[str, int | None] = {}
    remake_scores: list[float] = []
    for label in labels:
        t = titles.get(label.tmdb_id)
        if not t:
            continue
        for name in (t.title, t.original_title):
            norm = " ".join(name.lower().split()) if name else ""
            if norm:
                seen_titles[norm] = t.year
        kws = {k.lower() for k in (t.keywords or [])}
        if label.explicit and "remake" in kws:
            remake_scores.append(label.value)
    if remake_scores and (sum(remake_scores) / len(remake_scores)) >= 0.75:
        return np.zeros(len(candidates))

    out = np.zeros(len(candidates))
    for n, tmdb_id in enumerate(candidates):
        t = titles[tmdb_id]
        for name in (t.title, t.original_title):
            norm = " ".join(name.lower().split()) if name else ""
            if norm and norm in seen_titles:
                seen_year = seen_titles[norm]
                if seen_year is None or t.year is None or t.year != seen_year:
                    out[n] = REMAKE_PENALTY
                    break
    return out


def _reasons(
    vectors: Vectors,
    labels: Sequence[Label],
    titles: dict[int, Title],
    candidates: Sequence[int],
    p: _Prediction,
    favorite_people: Collection[int] = (),
) -> list[list[str]]:
    rated = vectors.matrix[[vectors.rows[label.tmdb_id] for label in labels]] > 0
    liked = np.array([label.explicit and label.value >= 0.6 for label in labels])
    fav_set = set(favorite_people)
    # People the user explicitly favorited or has rated well at least twice.
    favourite_people = {
        key
        for key, column in vectors.index.items()
        if key.split(":")[0] in PERSON_VERBS
        and (
            (len(key.split(":")) > 1 and int(key.split(":")[1]) in fav_set)
            or (rated[:, column] & liked).sum() >= 2
        )
    }
    out = []
    for n, tmdb_id in enumerate(candidates):
        x = vectors.matrix[vectors.rows[tmdb_id]]
        reasons = []
        people = [
            (
                float(x[vectors.index[key]] * p.coef[vectors.index[key]])
                + (
                    10.0 if (len(key.split(":")) > 1 and int(key.split(":")[1]) in fav_set) else 0.0
                ),
                key,
            )
            for key in favourite_people
            if x[vectors.index[key]] > 0
        ]
        for contribution, key in sorted(people, reverse=True)[:1]:
            kind = key.split(":")[0]
            pid_str = key.split(":")[1] if len(key.split(":")) > 1 else ""
            is_explicit = int(pid_str) in fav_set if pid_str.isdigit() else False
            if is_explicit:
                verb = PERSON_VERBS[kind].capitalize()
                reasons.append(f"{verb} your favourite {vectors.names[key]}")
            elif contribution > 0:
                reasons.append(f"You like films {PERSON_VERBS[kind]} {vectors.names[key]}")
        close = sorted(
            (
                (float(p.similarity[n, i]), labels[i].tmdb_id)
                for i in p.nearest[n]
                if labels[i].explicit and labels[i].value >= 0.75 and p.similarity[n, i] > 0.15
            ),
            reverse=True,
        )
        names = [titles[i].title for _, i in close[:2]]
        if names:
            reasons.append(f"Like {' and '.join(names)}, which you rated highly")
        out.append(reasons[:MAX_REASONS])
    return out


def _diversify(vectors: Vectors, candidates: Sequence[int], scores: Floats) -> list[int]:
    """Maximal marginal relevance over the top: each pick trades score for difference
    from the picks before it, so the first page isn't ten versions of one film."""
    order = [int(i) for i in np.argsort(-scores, kind="stable")]
    top = order[:DIVERSIFY_TOP]
    x = vectors.matrix[[vectors.rows[candidates[i]] for i in top]].astype(np.float64)
    closest = np.zeros(len(top))
    remaining = list(range(len(top)))
    picked: list[int] = []
    while remaining:
        values = [
            DIVERSITY_LAMBDA * scores[top[i]] - (1 - DIVERSITY_LAMBDA) * closest[i]
            for i in remaining
        ]
        best = remaining.pop(int(np.argmax(values)))
        picked.append(top[best])
        closest = np.maximum(closest, x @ x[best])
    return picked + order[DIVERSIFY_TOP:]


def score_rated(
    titles: dict[int, Title],
    labels: Sequence[Label],
    birth_year: int | None = None,
    favorite_people: Collection[int] = (),
) -> dict[int, float]:
    """Calculate leave-one-out / out-of-fold predicted scores (0.01–0.99) for rated films."""
    explicit = [label for label in labels if label.explicit and label.tmdb_id in titles]
    if len(explicit) < 2:
        return {}
    pool = [titles[label.tmdb_id] for label in labels if label.tmdb_id in titles]
    vectors = Vectors(pool)
    quality = _quality(pool)

    targets = [label.tmdb_id for label in explicit]
    predictions: dict[int, float] = {}

    adjust = _favorite_person_bonus(titles, targets, favorite_people) - _era_penalty(
        titles, labels, targets, birth_year
    )

    if len(explicit) < MIN_RATINGS_FOR_CV:
        for idx, label in enumerate(explicit):
            train = [
                lbl for lbl in labels if lbl.tmdb_id != label.tmdb_id and lbl.tmdb_id in titles
            ]
            if not train:
                continue
            p = _predict(vectors, train, [label.tmdb_id])
            cand_qual = quality[[vectors.rows[label.tmdb_id]]]
            blended = np.column_stack([p.neighbours, p.ridge, cand_qual]) @ np.array(
                COLD_START_BLEND
            )
            score = np.clip(blended[0] + adjust[idx], 0.01, 0.99)
            predictions[label.tmdb_id] = float(score)
        return predictions

    order = list(explicit)
    random.Random(0).shuffle(order)
    actual: list[float] = []
    parts: list[Floats] = []
    fold_targets: list[list[int]] = []
    for fold in range(FOLDS):
        held_out = order[fold::FOLDS]
        held_ids = {label.tmdb_id for label in held_out}
        train = [
            label for label in labels if label.tmdb_id not in held_ids and label.tmdb_id in titles
        ]
        t_ids = [label.tmdb_id for label in held_out]
        fold_targets.append(t_ids)
        p = _predict(vectors, train, t_ids)
        q = quality[[vectors.rows[i] for i in t_ids]]
        parts.append(np.column_stack([p.neighbours, p.ridge, q]))
        actual.extend(label.value for label in held_out)

    components, truth = np.vstack(parts), np.array(actual)
    blend = max(BLENDS, key=lambda b: spearman(components @ np.array(b), truth))
    predicted = components @ np.array(blend)
    slope, intercept = np.polyfit(predicted, truth, 1) if predicted.std() > 0 else (1.0, 0.0)
    if slope <= 0:
        slope, intercept = 1.0, 0.0

    all_held_ids = [t for ft in fold_targets for t in ft]
    target_idx_map = {t: i for i, t in enumerate(targets)}
    for row_idx, tmdb_id in enumerate(all_held_ids):
        blended = float(predicted[row_idx])
        own = intercept + slope * blended
        adj = float(adjust[target_idx_map[tmdb_id]])
        predictions[tmdb_id] = float(np.clip(own + adj, 0.01, 0.99))

    return predictions


@dataclass(frozen=True)
class Evaluation:
    ratings: int
    held_out: int
    model_spearman: float
    model_ndcg: float
    baseline_spearman: float
    baseline_ndcg: float


def evaluate(
    titles: dict[int, Title], labels: Sequence[Label], holdout: float = 0.2, seed: int = 0
) -> Evaluation:
    """Hold out some ratings, score them from the rest, and compare with ranking the same
    films by TMDb popularity."""
    explicit = [label for label in labels if label.explicit and label.tmdb_id in titles]
    random.Random(seed).shuffle(explicit)
    test = explicit[: max(1, int(len(explicit) * holdout))]
    test_ids = {label.tmdb_id for label in test}
    train = [label for label in labels if label.tmdb_id not in test_ids]
    by_id = {s.tmdb_id: s.score for s in score(titles, train, [t.tmdb_id for t in test])}
    truth = np.array([label.value for label in test])
    model = np.array([by_id[label.tmdb_id] for label in test])
    baseline = np.array([titles[label.tmdb_id].popularity or 0 for label in test])
    return Evaluation(
        ratings=len(explicit),
        held_out=len(test),
        model_spearman=spearman(model, truth),
        model_ndcg=ndcg(model, truth),
        baseline_spearman=spearman(baseline, truth),
        baseline_ndcg=ndcg(baseline, truth),
    )


def _ranks(values: Floats) -> Floats:
    """0-based ranks, ties sharing their average rank."""
    order = np.argsort(values, kind="stable")
    ranks = np.empty(len(values))
    ranks[order] = np.arange(len(values))
    for value in np.unique(values):
        tied = values == value
        ranks[tied] = ranks[tied].mean()
    return ranks


def spearman(predicted: Floats, truth: Floats) -> float:
    a, b = _ranks(predicted), _ranks(truth)
    if a.std() == 0 or b.std() == 0:
        return 0.0
    return float(np.corrcoef(a, b)[0, 1])


def ndcg(predicted: Floats, truth: Floats, k: int = 20) -> float:
    """Normalised discounted cumulative gain of the top k, with the true percentile as gain."""
    discounts = 1 / np.log2(np.arange(2, min(k, len(truth)) + 2))
    top = truth[np.argsort(-predicted, kind="stable")][: len(discounts)]
    ideal = np.sort(truth)[::-1][: len(discounts)]
    return float((top * discounts).sum() / (ideal * discounts).sum())
