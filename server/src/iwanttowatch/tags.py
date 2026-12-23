"""The fixed vocabulary for "what did you like most?" and "what didn't work?".

A fixed list, rather than free text or LLM-made tags, keeps tags comparable across
films and users, so they can be counted for the persona and used as recommender
features. Each film suggests a short list, the two tags that fit almost any film
first and then the best fits for its genres and keywords, so picking stays quick;
the rest sit behind "More", grouped by category.
"""

from dataclasses import dataclass, field
from typing import Literal

from iwanttowatch.models import Title

MAX_TAGS = 5
MAX_NOTE = 200
SUGGESTED_PER_FILM = 6
# The first CORE tags of each side fit almost any film, so every film suggests them.
ALWAYS_SUGGESTED = 2
SUGGESTED_ASPECTS_PER_FILM = 8
ALWAYS_SUGGESTED_ASPECTS = 2

Group = Literal["suggested", "more"]
Category = Literal["story", "performances", "craft", "feel"]


@dataclass(frozen=True)
class Tag:
    id: str
    label: str
    positive: bool
    genres: frozenset[str] = field(default_factory=frozenset)
    keywords: frozenset[str] = field(default_factory=frozenset)


@dataclass(frozen=True)
class TagAspect:
    """One two-sided aspect in the unified tag picker (positive ✓ and negative ✕)."""

    id: str
    label: str
    category: Category
    good_id: str
    bad_id: str
    extra_bad_ids: tuple[str, ...] = ()


def _split_genres(text: str) -> frozenset[str]:
    return frozenset(part.strip() for part in text.split(",") if part.strip())


def _split_keywords(text: str) -> frozenset[str]:
    return frozenset(part.strip().lower() for part in text.split(",") if part.strip())


def _tag(id: str, label: str, positive: bool, genres: str = "", keywords: str = "") -> Tag:
    return Tag(id, label, positive, _split_genres(genres), _split_keywords(keywords))


TAGS: tuple[Tag, ...] = (
    # Liked or loved.
    _tag("great_story", "Great story", True),
    _tag("great_acting", "Great acting", True),
    _tag("great_direction", "Great direction", True),
    _tag("beautiful_visuals", "Beautiful visuals", True, "Animation,Fantasy,Science Fiction,Adventure,War", "cgi,visual effects,cinematography,animation"),
    _tag("great_music", "Great music", True, "Music,Romance,Animation", "musical,song,soundtrack,score"),
    _tag("sharp_dialogue", "Sharp dialogue", True, "Comedy,Drama,Crime", "witty,dialogue,banter"),
    _tag("exciting", "Exciting", True, "Action,Adventure,Thriller", "suspense,chase,action hero"),
    _tag("great_action", "Great action scenes", True, "Action,Adventure", "martial arts,car chase,fight,gunfight,superhero,shootout,battle,stunt"),
    _tag("unexpected_suspense", "Unexpected suspense", True, "Thriller,Mystery,Crime,Horror", "suspense,tension,investigation"),
    _tag("clever_twist", "Clever twist", True, "Thriller,Mystery,Science Fiction", "twist ending,plot twist,surprise ending"),
    _tag("great_villain", "Great villain performance", True, "Thriller,Crime,Action,Horror", "villain,serial killer,psychopath,antagonist"),
    _tag("genuinely_scary", "Genuinely scary", True, "Horror,Thriller", "ghost,haunted,jump scare,demon,monster,slasher,supernatural"),
    _tag("made_me_laugh", "Made me laugh", True, "Comedy", "satire,dark comedy,parody,humor,funny"),
    _tag("feel_good", "Feel-good", True, "Comedy,Family,Romance,Animation,Music", "uplifting,wholesome,heartwarming,friendship"),
    _tag("moved_me", "Moved me", True, "Drama,Romance,War", "grief,loss of loved one,tragedy,tearjerker"),
    _tag("lovely_romance", "Lovely romance", True, "Romance", "love,wedding,dating,romantic relationship"),
    _tag("relatable_characters", "Relatable characters", True, "Drama,Comedy,Family", "coming of age,everyday life,family relationships"),
    _tag("slice_of_life", "Slice of life", True, "Drama,Comedy", "small town,family relationships,village,daily life"),
    _tag("felt_real", "Felt real", True, "Drama,Crime,History,Documentary", "based on true story,biography,historical,realistic"),
    _tag("thought_provoking", "Thought-provoking", True, "Drama,Science Fiction,Documentary", "dystopia,philosophy,social issues,morality,existential"),
    _tag("mind_bending", "Mind-bending", True, "Science Fiction,Mystery,Fantasy", "time travel,dream,parallel world,multiverse,reality"),
    _tag("world_building", "Great world-building", True, "Fantasy,Science Fiction,Animation,Adventure", "alien,magic,kingdom,mythology,dystopia"),
    _tag("epic_scale", "Epic scale", True, "History,War,Adventure,Fantasy", "epic,battle,dynasty,empire,spectacle"),
    _tag("great_with_family", "Great with family", True, "Family,Animation", "children,kids,family,wholesome,friendship"),
    _tag("learned_something", "Learned something", True, "Documentary,History", "biography,historical figure,investigation,nature"),
    _tag("great_cinematography", "Stunning cinematography", True, "Drama,Adventure,History,War,Western", "cinematography,visuals,landscape,camera"),
    _tag("great_pacing", "Great pacing", True, "Action,Thriller,Mystery,Crime,Adventure", "fast-paced,gripping,page-turner"),
    _tag("creative_original", "Original concept", True, "Science Fiction,Fantasy,Comedy,Mystery", "unique,original,inventive,surreal"),
    _tag("great_chemistry", "Great chemistry", True, "Drama,Romance,Crime", "ensemble,buddy,duo,chemistry,friendship"),
    _tag("atmospheric", "Atmospheric", True, "Horror,Mystery,Drama", "moody,gothic,noir,atmospheric,isolation"),
    _tag("cozy_comfort", "Cozy & comfort watch", True, "Comedy,Family,Animation", "comfort,cozy,wholesome,nostalgia,holiday"),
    _tag("dark_intense", "Dark & intense", True, "Crime,Drama,Horror", "gritty,violence,dark,intense,bleak,brutal"),
    _tag("rewatchable", "Highly rewatchable", True, "Comedy,Action,Science Fiction,Animation", "cult,classic,fun,favorite"),
    # Positive counterparts for previously negative-only aspects.
    _tag("satisfying_ending", "Satisfying ending", True, "Drama,Mystery,Science Fiction", "ending,finale,closure"),
    _tag("tight_plotting", "Tight plotting", True, "Mystery,Science Fiction", "plot,whodunit,heist"),
    _tag("tight_runtime", "Just the right length", True, "History,War", "runtime"),
    # Didn't like.
    _tag("weak_story", "Weak story", False, "Drama,Action,Thriller,Science Fiction", "poor writing,plothole"),
    _tag("predictable", "Predictable", False, "Mystery,Thriller,Romance,Horror", "formulaic,predictable"),
    _tag("too_slow", "Too slow", False, "Drama,Mystery,Western,Horror", "slow burn,slow,pacing"),
    _tag("too_long", "Too long", False, "Drama,History,Action,War", "runtime,long"),
    _tag("unconvincing_acting", "Unconvincing acting", False, "Drama,Romance,Horror", "acting,performance"),
    _tag("disappointing_ending", "Disappointing ending", False, "Thriller,Mystery,Drama,Science Fiction", "ending,anti-climax,twist"),
    _tag("cliched", "Clichéd", False, "Action,Romance,Horror,Comedy", "cliche,trope,formulaic"),
    _tag("too_violent", "Too violent", False, "Action,Horror,Crime,War,Thriller", "gore,violence,bloody,torture"),
    _tag("not_funny", "Not funny", False, "Comedy", "unfunny,bad humor"),
    _tag("not_scary", "Not scary", False, "Horror", "tame,unfrightening"),
    _tag("confusing", "Confusing", False, "Science Fiction,Mystery,Fantasy", "time travel,nonlinear timeline,convoluted"),
    _tag("overhyped", "Overhyped", False),
    _tag("pacing_issues", "Pacing issues / Drags", False, "Drama,Action,Adventure,Science Fiction", "drag,uneven,filler"),
    _tag("flat_characters", "Flat characters", False, "Drama,Action,Horror,Thriller", "shallow,unlikable,forgettable"),
    _tag("plot_holes", "Plot holes / Illogical", False, "Thriller,Mystery,Science Fiction,Action", "plothole,contrived,nonsense"),
    _tag("cringe_dialogue", "Awkward dialogue", False, "Romance,Drama,Comedy,Action", "dialogue,cringe,cheesy"),
    _tag("poor_cgi", "Poor CGI / effects", False, "Science Fiction,Fantasy,Action,Adventure", "cgi,effects,green screen,cheap"),
    _tag("wasted_potential", "Wasted potential", False, "Drama,Science Fiction,Fantasy,Thriller", "disappointing,underwhelming,missed opportunity"),
    _tag("boring", "Boring", False, "Drama,Documentary,Horror", "dull,tedious,uninteresting"),
    _tag("inconsistent_tone", "Inconsistent tone", False, "Comedy,Horror,Drama,Action", "tonal clash,jarring,mood swings"),
    # Negative counterparts for previously positive-only aspects.
    _tag("underdeveloped_world", "Underdeveloped world", False, "Fantasy,Science Fiction,Adventure", "worldbuilding,alien,magic,dystopia"),
    _tag("weak_chemistry", "No chemistry", False, "Drama,Romance", "ensemble,buddy,duo,chemistry"),
    _tag("weak_villain", "Weak villain", False, "Thriller,Action,Horror", "villain,antagonist"),
    _tag("forgettable_music", "Forgettable music", False, "Music,Animation", "musical,soundtrack,score"),
    _tag("weak_action", "Weak action scenes", False, "Action,Adventure", "martial arts,car chase,fight,stunt"),
    _tag("flat_cinematography", "Bland cinematography", False, "Drama,History,War,Western", "cinematography,camera"),
    _tag("lifeless_atmosphere", "Flat atmosphere", False, "Horror,Mystery", "gothic,noir,atmospheric"),
    _tag("small_scale", "Underwhelming scale", False, "History,War,Fantasy", "epic,battle,spectacle"),
    _tag("no_tension", "Lacked tension", False, "Thriller,Mystery,Horror", "suspense,tension"),
    _tag("emotionally_flat", "Left me cold", False, "Drama,War", "grief,tragedy,tearjerker"),
    _tag("forced_romance", "Forced romance", False, "Romance", "love,wedding,romantic relationship"),
    _tag("bleak_heavy", "Too bleak / Heavy", False, "Drama,War", "depressing,bleak,tragedy"),
    _tag("felt_contrived", "Felt contrived", False, "Drama,Crime,Documentary", "based on true story,realistic"),
    _tag("not_for_family", "Not family-friendly", False, "Family,Animation", "children,kids,family"),
    _tag("stressful_watch", "Exhausting watch", False, "Thriller,Drama,Horror", "anxiety,stressful,intense"),
    _tag("aimless", "Felt aimless", False, "Drama", "small town,daily life"),
    _tag("shallow_take", "Surface-level", False, "Documentary,History", "biography,investigation"),
)  # fmt: skip

BY_ID = {tag.id: tag for tag in TAGS}

# The usual picks, in order: the first ALWAYS_SUGGESTED are suggested for every film,
# and the rest break ties between equally fitting tags.
CORE = {
    True: (
        "great_story", "great_acting", "great_direction", "great_music", "beautiful_visuals",
        "sharp_dialogue", "made_me_laugh", "moved_me", "unexpected_suspense", "exciting",
    ),
    False: (
        "weak_story", "predictable", "too_slow", "too_long", "unconvincing_acting",
        "disappointing_ending", "cliched", "overhyped",
    ),
}  # fmt: skip


_CATEGORIES: dict[Category, str] = {
    "story": (
        "great_story,sharp_dialogue,clever_twist,thought_provoking,mind_bending,world_building,"
        "creative_original,satisfying_ending,tight_plotting,weak_story,predictable,"
        "disappointing_ending,cliched,confusing,plot_holes,cringe_dialogue,wasted_potential,"
        "underdeveloped_world"
    ),
    "performances": (
        "great_acting,great_villain,great_chemistry,relatable_characters,unconvincing_acting,"
        "flat_characters,weak_chemistry,weak_villain"
    ),
    "craft": (
        "great_direction,beautiful_visuals,great_music,great_action,great_cinematography,"
        "great_pacing,epic_scale,atmospheric,tight_runtime,too_slow,too_long,pacing_issues,"
        "poor_cgi,inconsistent_tone,forgettable_music,weak_action,flat_cinematography,"
        "lifeless_atmosphere,small_scale"
    ),
    "feel": (
        "exciting,unexpected_suspense,genuinely_scary,made_me_laugh,feel_good,moved_me,"
        "lovely_romance,slice_of_life,felt_real,great_with_family,learned_something,"
        "cozy_comfort,dark_intense,rewatchable,too_violent,not_funny,not_scary,overhyped,"
        "boring,no_tension,emotionally_flat,forced_romance,bleak_heavy,felt_contrived,"
        "not_for_family,stressful_watch,aimless,shallow_take"
    ),
}
# Groups the tags behind "More": what happens, who's in it, how it's made, how it felt.
CATEGORY: dict[str, Category] = {
    id: category for category, ids in _CATEGORIES.items() for id in ids.split(",")
}

# Every aspect combines a positive and negative tag into a single two-sided chip (✓ / ✕).
# Ordered with the two universal aspects first, then common picks to break ties cleanly.
ASPECTS: tuple[TagAspect, ...] = (
    # Always suggested (2)
    TagAspect("story", "Story", "story", "great_story", "weak_story"),
    TagAspect("acting", "Acting", "performances", "great_acting", "unconvincing_acting"),
    # Story & writing
    TagAspect("dialogue", "Dialogue", "story", "sharp_dialogue", "cringe_dialogue"),
    TagAspect("twists", "Twists", "story", "clever_twist", "predictable"),
    TagAspect("originality", "Originality", "story", "creative_original", "cliched"),
    TagAspect("ending", "Ending", "story", "satisfying_ending", "disappointing_ending"),
    TagAspect("depth", "Depth", "story", "thought_provoking", "wasted_potential"),
    TagAspect("complexity", "Complexity", "story", "mind_bending", "confusing"),
    TagAspect("logic", "Plot logic", "story", "tight_plotting", "plot_holes"),
    TagAspect("world_building", "World-building", "story", "world_building", "underdeveloped_world"),
    # Characters & acting
    TagAspect("characters", "Characters", "performances", "relatable_characters", "flat_characters"),
    TagAspect("chemistry", "Chemistry", "performances", "great_chemistry", "weak_chemistry"),
    TagAspect("villain", "Villain", "performances", "great_villain", "weak_villain"),
    # Craft
    TagAspect("pacing", "Pacing", "craft", "great_pacing", "too_slow", ("pacing_issues",)),
    TagAspect("direction", "Direction", "craft", "great_direction", "inconsistent_tone"),
    TagAspect("visuals", "Visuals", "craft", "beautiful_visuals", "poor_cgi"),
    TagAspect("music", "Music", "craft", "great_music", "forgettable_music"),
    TagAspect("runtime", "Runtime", "craft", "tight_runtime", "too_long"),
    TagAspect("action", "Action", "craft", "great_action", "weak_action"),
    TagAspect("cinematography", "Cinematography", "craft", "great_cinematography", "flat_cinematography"),
    TagAspect("atmosphere", "Atmosphere", "craft", "atmospheric", "lifeless_atmosphere"),
    TagAspect("scale", "Scale", "craft", "epic_scale", "small_scale"),
    # How it felt
    TagAspect("excitement", "Excitement", "feel", "exciting", "boring"),
    TagAspect("humor", "Humor", "feel", "made_me_laugh", "not_funny"),
    TagAspect("suspense", "Suspense", "feel", "unexpected_suspense", "no_tension"),
    TagAspect("emotion", "Emotion", "feel", "moved_me", "emotionally_flat"),
    TagAspect("romance", "Romance", "feel", "lovely_romance", "forced_romance"),
    TagAspect("feel_good", "Feel-good", "feel", "feel_good", "bleak_heavy"),
    TagAspect("scares", "Scares", "feel", "genuinely_scary", "not_scary"),
    TagAspect("intensity", "Intensity", "feel", "dark_intense", "too_violent"),
    TagAspect("realism", "Realism", "feel", "felt_real", "felt_contrived"),
    TagAspect("rewatchability", "Rewatchability", "feel", "rewatchable", "overhyped"),
    TagAspect("family", "Family watch", "feel", "great_with_family", "not_for_family"),
    TagAspect("comfort", "Comfort watch", "feel", "cozy_comfort", "stressful_watch"),
    TagAspect("slice_of_life", "Slice of life", "feel", "slice_of_life", "aimless"),
    TagAspect("educational", "Educational", "feel", "learned_something", "shallow_take"),
)  # fmt: skip

CORE_ASPECTS: tuple[str, ...] = (
    "story", "acting", "pacing", "direction", "visuals", "music", "dialogue", "humor",
    "emotion", "suspense", "excitement", "romance", "twists", "characters",
)  # fmt: skip


def options_for(title: Title, positive: bool) -> list[tuple[Tag, Group, bool]]:
    """Every tag of one polarity: the suggestions first (the always-suggested tags, then
    the best fits for the film's genres and keywords), then the rest in list order.

    The flag marks suggestions picked because they fit this film, so the picker can show
    which ones came from its genres and keywords."""
    genres = set(title.genres)
    keywords = {k.strip().lower() for k in title.keywords}
    core = CORE[positive]

    def fit(tag: Tag) -> int:
        return 2 * len(tag.keywords & keywords) + len(tag.genres & genres)

    def usual(tag: Tag) -> int:
        return core.index(tag.id) if tag.id in core else len(core)

    def rank(tag: Tag) -> tuple[bool, int, int]:
        if usual(tag) < ALWAYS_SUGGESTED:
            return (False, 0, usual(tag))
        return (True, -fit(tag), usual(tag))

    pool = [t for t in TAGS if t.positive == positive]
    suggested = sorted(pool, key=rank)[:SUGGESTED_PER_FILM]
    return [(t, "suggested", usual(t) >= ALWAYS_SUGGESTED and fit(t) > 0) for t in suggested] + [
        (t, "more", False) for t in pool if t not in suggested
    ]


def aspects_for(title: Title) -> list[tuple[TagAspect, Group, bool]]:
    """Every unified two-sided aspect: the top suggestions for this film first, then the rest.

    An aspect's fit score combines the genres and keywords of its positive and negative tags.
    """
    genres = set(title.genres)
    keywords = {k.strip().lower() for k in title.keywords}

    def fit(aspect: TagAspect) -> int:
        good = BY_ID[aspect.good_id]
        bad = BY_ID[aspect.bad_id]
        aspect_keywords = good.keywords | bad.keywords
        aspect_genres = good.genres | bad.genres
        return 2 * len(aspect_keywords & keywords) + len(aspect_genres & genres)

    def usual(aspect: TagAspect) -> int:
        return CORE_ASPECTS.index(aspect.id) if aspect.id in CORE_ASPECTS else len(CORE_ASPECTS)

    def rank(aspect: TagAspect) -> tuple[bool, int, int]:
        if usual(aspect) < ALWAYS_SUGGESTED_ASPECTS:
            return (False, 0, usual(aspect))
        return (True, -fit(aspect), usual(aspect))

    suggested = sorted(ASPECTS, key=rank)[:SUGGESTED_ASPECTS_PER_FILM]
    return [
        (a, "suggested", usual(a) >= ALWAYS_SUGGESTED_ASPECTS and fit(a) > 0) for a in suggested
    ] + [(a, "more", False) for a in ASPECTS if a not in suggested]
