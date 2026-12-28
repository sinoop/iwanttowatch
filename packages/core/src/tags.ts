/**
 * The fixed vocabulary for "what did you like most?" and "what didn't work?".
 *
 * A fixed list, rather than free text or LLM-made tags, keeps tags comparable across
 * films and users, so they can be counted for the persona and used as recommender
 * features. Each film suggests a short list, the two tags that fit almost any film
 * first and then the best fits for its genres and keywords, so picking stays quick;
 * the rest sit behind "More", grouped by category.
 */

import type { TitleRecord } from './types'

export const MAX_TAGS = 5
export const MAX_NOTE = 200
export const SUGGESTED_PER_FILM = 6
export const ALWAYS_SUGGESTED = 2
export const SUGGESTED_ASPECTS_PER_FILM = 8
export const ALWAYS_SUGGESTED_ASPECTS = 2

export type TagGroup = 'suggested' | 'more'
export type TagCategory = 'story' | 'performances' | 'craft' | 'feel'

export interface Tag {
  readonly id: string
  readonly label: string
  readonly positive: boolean
  readonly genres: ReadonlySet<string>
  readonly keywords: ReadonlySet<string>
}

export interface TagAspect {
  readonly id: string
  readonly label: string
  readonly category: TagCategory
  readonly goodId: string
  readonly badId: string
  readonly extraBadIds: readonly string[]
}

function splitGenres(text: string): ReadonlySet<string> {
  return new Set(
    text
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  )
}

function splitKeywords(text: string): ReadonlySet<string> {
  return new Set(
    text
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean),
  )
}

function makeTag(id: string, label: string, positive: boolean, genres = '', keywords = ''): Tag {
  return {
    id,
    label,
    positive,
    genres: splitGenres(genres),
    keywords: splitKeywords(keywords),
  }
}

export const TAGS: readonly Tag[] = [
  // Liked or loved.
  makeTag('great_story', 'Great story', true),
  makeTag('great_acting', 'Great acting', true),
  makeTag('great_direction', 'Great direction', true),
  makeTag('beautiful_visuals', 'Beautiful visuals', true, 'Animation,Fantasy,Science Fiction,Adventure,War', 'cgi,visual effects,cinematography,animation'),
  makeTag('great_music', 'Great music', true, 'Music,Romance,Animation', 'musical,song,soundtrack,score'),
  makeTag('sharp_dialogue', 'Sharp dialogue', true, 'Comedy,Drama,Crime', 'witty,dialogue,banter'),
  makeTag('exciting', 'Exciting', true, 'Action,Adventure,Thriller', 'suspense,chase,action hero'),
  makeTag('great_action', 'Great action scenes', true, 'Action,Adventure', 'martial arts,car chase,fight,gunfight,superhero,shootout,battle,stunt'),
  makeTag('unexpected_suspense', 'Unexpected suspense', true, 'Thriller,Mystery,Crime,Horror', 'suspense,tension,investigation'),
  makeTag('clever_twist', 'Clever twist', true, 'Thriller,Mystery,Science Fiction', 'twist ending,plot twist,surprise ending'),
  makeTag('great_villain', 'Great villain performance', true, 'Thriller,Crime,Action,Horror', 'villain,serial killer,psychopath,antagonist'),
  makeTag('genuinely_scary', 'Genuinely scary', true, 'Horror,Thriller', 'ghost,haunted,jump scare,demon,monster,slasher,supernatural'),
  makeTag('made_me_laugh', 'Made me laugh', true, 'Comedy', 'satire,dark comedy,parody,humor,funny'),
  makeTag('feel_good', 'Feel-good', true, 'Comedy,Family,Romance,Animation,Music', 'uplifting,wholesome,heartwarming,friendship'),
  makeTag('moved_me', 'Moved me', true, 'Drama,Romance,War', 'grief,loss of loved one,tragedy,tearjerker'),
  makeTag('lovely_romance', 'Lovely romance', true, 'Romance', 'love,wedding,dating,romantic relationship'),
  makeTag('relatable_characters', 'Relatable characters', true, 'Drama,Comedy,Family', 'coming of age,everyday life,family relationships'),
  makeTag('slice_of_life', 'Slice of life', true, 'Drama,Comedy', 'small town,family relationships,village,daily life'),
  makeTag('felt_real', 'Felt real', true, 'Drama,Crime,History,Documentary', 'based on true story,biography,historical,realistic'),
  makeTag('thought_provoking', 'Thought-provoking', true, 'Drama,Science Fiction,Documentary', 'dystopia,philosophy,social issues,morality,existential'),
  makeTag('mind_bending', 'Mind-bending', true, 'Science Fiction,Mystery,Fantasy', 'time travel,dream,parallel world,multiverse,reality'),
  makeTag('world_building', 'Great world-building', true, 'Fantasy,Science Fiction,Animation,Adventure', 'alien,magic,kingdom,mythology,dystopia'),
  makeTag('epic_scale', 'Epic scale', true, 'History,War,Adventure,Fantasy', 'epic,battle,dynasty,empire,spectacle'),
  makeTag('great_with_family', 'Great with family', true, 'Family,Animation', 'children,kids,family,wholesome,friendship'),
  makeTag('learned_something', 'Learned something', true, 'Documentary,History', 'biography,historical figure,investigation,nature'),
  makeTag('great_cinematography', 'Stunning cinematography', true, 'Drama,Adventure,History,War,Western', 'cinematography,visuals,landscape,camera'),
  makeTag('great_pacing', 'Great pacing', true, 'Action,Thriller,Mystery,Crime,Adventure', 'fast-paced,gripping,page-turner'),
  makeTag('creative_original', 'Original concept', true, 'Science Fiction,Fantasy,Comedy,Mystery', 'unique,original,inventive,surreal'),
  makeTag('great_chemistry', 'Great chemistry', true, 'Drama,Romance,Crime', 'ensemble,buddy,duo,chemistry,friendship'),
  makeTag('atmospheric', 'Atmospheric', true, 'Horror,Mystery,Drama', 'moody,gothic,noir,atmospheric,isolation'),
  makeTag('cozy_comfort', 'Cozy & comfort watch', true, 'Comedy,Family,Animation', 'comfort,cozy,wholesome,nostalgia,holiday'),
  makeTag('dark_intense', 'Dark & intense', true, 'Crime,Drama,Horror', 'gritty,violence,dark,intense,bleak,brutal'),
  makeTag('rewatchable', 'Highly rewatchable', true, 'Comedy,Action,Science Fiction,Animation', 'cult,classic,fun,favorite'),
  // Positive counterparts for previously negative-only aspects.
  makeTag('satisfying_ending', 'Satisfying ending', true, 'Drama,Mystery,Science Fiction', 'ending,finale,closure'),
  makeTag('tight_plotting', 'Tight plotting', true, 'Mystery,Science Fiction', 'plot,whodunit,heist'),
  makeTag('tight_runtime', 'Just the right length', true, 'History,War', 'runtime'),
  // Didn't like.
  makeTag('weak_story', 'Weak story', false, 'Drama,Action,Thriller,Science Fiction', 'poor writing,plothole'),
  makeTag('predictable', 'Predictable', false, 'Mystery,Thriller,Romance,Horror', 'formulaic,predictable'),
  makeTag('too_slow', 'Too slow', false, 'Drama,Mystery,Western,Horror', 'slow burn,slow,pacing'),
  makeTag('too_long', 'Too long', false, 'Drama,History,Action,War', 'runtime,long'),
  makeTag('unconvincing_acting', 'Unconvincing acting', false, 'Drama,Romance,Horror', 'acting,performance'),
  makeTag('disappointing_ending', 'Disappointing ending', false, 'Thriller,Mystery,Drama,Science Fiction', 'ending,anti-climax,twist'),
  makeTag('cliched', 'Clichéd', false, 'Action,Romance,Horror,Comedy', 'cliche,trope,formulaic'),
  makeTag('too_violent', 'Too violent', false, 'Action,Horror,Crime,War,Thriller', 'gore,violence,bloody,torture'),
  makeTag('not_funny', 'Not funny', false, 'Comedy', 'unfunny,bad humor'),
  makeTag('not_scary', 'Not scary', false, 'Horror', 'tame,unfrightening'),
  makeTag('confusing', 'Confusing', false, 'Science Fiction,Mystery,Fantasy', 'time travel,nonlinear timeline,convoluted'),
  makeTag('overhyped', 'Overhyped', false),
  makeTag('pacing_issues', 'Pacing issues / Drags', false, 'Drama,Action,Adventure,Science Fiction', 'drag,uneven,filler'),
  makeTag('flat_characters', 'Flat characters', false, 'Drama,Action,Horror,Thriller', 'shallow,unlikable,forgettable'),
  makeTag('plot_holes', 'Plot holes / Illogical', false, 'Thriller,Mystery,Science Fiction,Action', 'plothole,contrived,nonsense'),
  makeTag('cringe_dialogue', 'Awkward dialogue', false, 'Romance,Drama,Comedy,Action', 'dialogue,cringe,cheesy'),
  makeTag('poor_cgi', 'Poor CGI / effects', false, 'Science Fiction,Fantasy,Action,Adventure', 'cgi,effects,green screen,cheap'),
  makeTag('wasted_potential', 'Wasted potential', false, 'Drama,Science Fiction,Fantasy,Thriller', 'disappointing,underwhelming,missed opportunity'),
  makeTag('boring', 'Boring', false, 'Drama,Documentary,Horror', 'dull,tedious,uninteresting'),
  makeTag('inconsistent_tone', 'Inconsistent tone', false, 'Comedy,Horror,Drama,Action', 'tonal clash,jarring,mood swings'),
  // Negative counterparts for previously positive-only aspects.
  makeTag('underdeveloped_world', 'Underdeveloped world', false, 'Fantasy,Science Fiction,Adventure', 'worldbuilding,alien,magic,dystopia'),
  makeTag('weak_chemistry', 'No chemistry', false, 'Drama,Romance', 'ensemble,buddy,duo,chemistry'),
  makeTag('weak_villain', 'Weak villain', false, 'Thriller,Action,Horror', 'villain,antagonist'),
  makeTag('forgettable_music', 'Forgettable music', false, 'Music,Animation', 'musical,soundtrack,score'),
  makeTag('weak_action', 'Weak action scenes', false, 'Action,Adventure', 'martial arts,car chase,fight,stunt'),
  makeTag('flat_cinematography', 'Bland cinematography', false, 'Drama,History,War,Western', 'cinematography,camera'),
  makeTag('lifeless_atmosphere', 'Flat atmosphere', false, 'Horror,Mystery', 'gothic,noir,atmospheric'),
  makeTag('small_scale', 'Underwhelming scale', false, 'History,War,Fantasy', 'epic,battle,spectacle'),
  makeTag('no_tension', 'Lacked tension', false, 'Thriller,Mystery,Horror', 'suspense,tension'),
  makeTag('emotionally_flat', 'Left me cold', false, 'Drama,War', 'grief,tragedy,tearjerker'),
  makeTag('forced_romance', 'Forced romance', false, 'Romance', 'love,wedding,romantic relationship'),
  makeTag('bleak_heavy', 'Too bleak / Heavy', false, 'Drama,War', 'depressing,bleak,tragedy'),
  makeTag('felt_contrived', 'Felt contrived', false, 'Drama,Crime,Documentary', 'based on true story,realistic'),
  makeTag('not_for_family', 'Not family-friendly', false, 'Family,Animation', 'children,kids,family'),
  makeTag('stressful_watch', 'Exhausting watch', false, 'Thriller,Drama,Horror', 'anxiety,stressful,intense'),
  makeTag('aimless', 'Felt aimless', false, 'Drama', 'small town,daily life'),
  makeTag('shallow_take', 'Surface-level', false, 'Documentary,History', 'biography,investigation'),
]

export const TAGS_BY_ID: Readonly<Record<string, Tag>> = Object.fromEntries(
  TAGS.map((tag) => [tag.id, tag]),
)

export const CORE_TAGS: Readonly<{ positive: readonly string[]; negative: readonly string[] }> = {
  positive: [
    'great_story',
    'great_acting',
    'great_direction',
    'great_music',
    'beautiful_visuals',
    'sharp_dialogue',
    'made_me_laugh',
    'moved_me',
    'unexpected_suspense',
    'exciting',
  ],
  negative: [
    'weak_story',
    'predictable',
    'too_slow',
    'too_long',
    'unconvincing_acting',
    'disappointing_ending',
    'cliched',
    'overhyped',
  ],
}

const RAW_CATEGORIES: Readonly<Record<TagCategory, string>> = {
  story:
    'great_story,sharp_dialogue,clever_twist,thought_provoking,mind_bending,world_building,' +
    'creative_original,satisfying_ending,tight_plotting,weak_story,predictable,' +
    'disappointing_ending,cliched,confusing,plot_holes,cringe_dialogue,wasted_potential,' +
    'underdeveloped_world',
  performances:
    'great_acting,great_villain,great_chemistry,relatable_characters,unconvincing_acting,' +
    'flat_characters,weak_chemistry,weak_villain',
  craft:
    'great_direction,beautiful_visuals,great_music,great_action,great_cinematography,' +
    'great_pacing,epic_scale,atmospheric,tight_runtime,too_slow,too_long,pacing_issues,' +
    'poor_cgi,inconsistent_tone,forgettable_music,weak_action,flat_cinematography,' +
    'lifeless_atmosphere,small_scale',
  feel:
    'exciting,unexpected_suspense,genuinely_scary,made_me_laugh,feel_good,moved_me,' +
    'lovely_romance,slice_of_life,felt_real,great_with_family,learned_something,' +
    'cozy_comfort,dark_intense,rewatchable,too_violent,not_funny,not_scary,overhyped,' +
    'boring,no_tension,emotionally_flat,forced_romance,bleak_heavy,felt_contrived,' +
    'not_for_family,stressful_watch,aimless,shallow_take',
}

export const TAG_CATEGORY: Readonly<Record<string, TagCategory>> = Object.fromEntries(
  (Object.entries(RAW_CATEGORIES) as [TagCategory, string][]).flatMap(([category, ids]) =>
    ids.split(',').map((id) => [id, category]),
  ),
)

function makeAspect(
  id: string,
  label: string,
  category: TagCategory,
  goodId: string,
  badId: string,
  extraBadIds: readonly string[] = [],
): TagAspect {
  return { id, label, category, goodId, badId, extraBadIds }
}

export const ASPECTS: readonly TagAspect[] = [
  makeAspect('story', 'Story', 'story', 'great_story', 'weak_story'),
  makeAspect('acting', 'Acting', 'performances', 'great_acting', 'unconvincing_acting'),
  makeAspect('dialogue', 'Dialogue', 'story', 'sharp_dialogue', 'cringe_dialogue'),
  makeAspect('twists', 'Twists', 'story', 'clever_twist', 'predictable'),
  makeAspect('originality', 'Originality', 'story', 'creative_original', 'cliched'),
  makeAspect('ending', 'Ending', 'story', 'satisfying_ending', 'disappointing_ending'),
  makeAspect('depth', 'Depth', 'story', 'thought_provoking', 'wasted_potential'),
  makeAspect('complexity', 'Complexity', 'story', 'mind_bending', 'confusing'),
  makeAspect('logic', 'Plot logic', 'story', 'tight_plotting', 'plot_holes'),
  makeAspect('world_building', 'World-building', 'story', 'world_building', 'underdeveloped_world'),
  makeAspect('characters', 'Characters', 'performances', 'relatable_characters', 'flat_characters'),
  makeAspect('chemistry', 'Chemistry', 'performances', 'great_chemistry', 'weak_chemistry'),
  makeAspect('villain', 'Villain', 'performances', 'great_villain', 'weak_villain'),
  makeAspect('pacing', 'Pacing', 'craft', 'great_pacing', 'too_slow', ['pacing_issues']),
  makeAspect('direction', 'Direction', 'craft', 'great_direction', 'inconsistent_tone'),
  makeAspect('visuals', 'Visuals', 'craft', 'beautiful_visuals', 'poor_cgi'),
  makeAspect('music', 'Music', 'craft', 'great_music', 'forgettable_music'),
  makeAspect('runtime', 'Runtime', 'craft', 'tight_runtime', 'too_long'),
  makeAspect('action', 'Action', 'craft', 'great_action', 'weak_action'),
  makeAspect('cinematography', 'Cinematography', 'craft', 'great_cinematography', 'flat_cinematography'),
  makeAspect('atmosphere', 'Atmosphere', 'craft', 'atmospheric', 'lifeless_atmosphere'),
  makeAspect('scale', 'Scale', 'craft', 'epic_scale', 'small_scale'),
  makeAspect('excitement', 'Excitement', 'feel', 'exciting', 'boring'),
  makeAspect('humor', 'Humor', 'feel', 'made_me_laugh', 'not_funny'),
  makeAspect('suspense', 'Suspense', 'feel', 'unexpected_suspense', 'no_tension'),
  makeAspect('emotion', 'Emotion', 'feel', 'moved_me', 'emotionally_flat'),
  makeAspect('romance', 'Romance', 'feel', 'lovely_romance', 'forced_romance'),
  makeAspect('feel_good', 'Feel-good', 'feel', 'feel_good', 'bleak_heavy'),
  makeAspect('scares', 'Scares', 'feel', 'genuinely_scary', 'not_scary'),
  makeAspect('intensity', 'Intensity', 'feel', 'dark_intense', 'too_violent'),
  makeAspect('realism', 'Realism', 'feel', 'felt_real', 'felt_contrived'),
  makeAspect('rewatchability', 'Rewatchability', 'feel', 'rewatchable', 'overhyped'),
  makeAspect('family', 'Family watch', 'feel', 'great_with_family', 'not_for_family'),
  makeAspect('comfort', 'Comfort watch', 'feel', 'cozy_comfort', 'stressful_watch'),
  makeAspect('slice_of_life', 'Slice of life', 'feel', 'slice_of_life', 'aimless'),
  makeAspect('educational', 'Educational', 'feel', 'learned_something', 'shallow_take'),
]

export const CORE_ASPECTS: readonly string[] = [
  'story',
  'acting',
  'pacing',
  'direction',
  'visuals',
  'music',
  'dialogue',
  'humor',
  'emotion',
  'suspense',
  'excitement',
  'romance',
  'twists',
  'characters',
]

function intersectionCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0
  for (const item of a) {
    if (b.has(item)) count++
  }
  return count
}

function compareRank(
  a: [boolean, number, number],
  b: [boolean, number, number],
): number {
  if (a[0] !== b[0]) return a[0] ? 1 : -1
  if (a[1] !== b[1]) return a[1] - b[1]
  return a[2] - b[2]
}

export interface TagOptionEntry {
  tag: Tag
  group: TagGroup
  fits: boolean
}

export function optionsFor(
  title: Pick<TitleRecord, 'genres' | 'keywords'>,
  positive: boolean,
): TagOptionEntry[] {
  const genres = new Set(title.genres)
  const keywords = new Set(title.keywords.map((k) => k.trim().toLowerCase()))
  const core = positive ? CORE_TAGS.positive : CORE_TAGS.negative

  const fit = (tag: Tag): number =>
    2 * intersectionCount(tag.keywords, keywords) + intersectionCount(tag.genres, genres)

  const usual = (tag: Tag): number => {
    const idx = core.indexOf(tag.id)
    return idx >= 0 ? idx : core.length
  }

  const rank = (tag: Tag): [boolean, number, number] => {
    const u = usual(tag)
    if (u < ALWAYS_SUGGESTED) return [false, 0, u]
    return [true, -fit(tag), u]
  }

  const pool = TAGS.filter((t) => t.positive === positive)
  const suggested = [...pool]
    .sort((a, b) => compareRank(rank(a), rank(b)))
    .slice(0, SUGGESTED_PER_FILM)
  const suggestedSet = new Set(suggested.map((t) => t.id))

  return [
    ...suggested.map((tag) => ({
      tag,
      group: 'suggested' as const,
      fits: usual(tag) >= ALWAYS_SUGGESTED && fit(tag) > 0,
    })),
    ...pool
      .filter((tag) => !suggestedSet.has(tag.id))
      .map((tag) => ({ tag, group: 'more' as const, fits: false })),
  ]
}

export interface AspectOptionEntry {
  aspect: TagAspect
  group: TagGroup
  fits: boolean
}

export function aspectsFor(
  title: Pick<TitleRecord, 'genres' | 'keywords'>,
): AspectOptionEntry[] {
  const genres = new Set(title.genres)
  const keywords = new Set(title.keywords.map((k) => k.trim().toLowerCase()))

  const fit = (aspect: TagAspect): number => {
    const good = TAGS_BY_ID[aspect.goodId]!
    const bad = TAGS_BY_ID[aspect.badId]!
    const aspectKeywords = new Set([...good.keywords, ...bad.keywords])
    const aspectGenres = new Set([...good.genres, ...bad.genres])
    return 2 * intersectionCount(aspectKeywords, keywords) + intersectionCount(aspectGenres, genres)
  }

  const usual = (aspect: TagAspect): number => {
    const idx = CORE_ASPECTS.indexOf(aspect.id)
    return idx >= 0 ? idx : CORE_ASPECTS.length
  }

  const rank = (aspect: TagAspect): [boolean, number, number] => {
    const u = usual(aspect)
    if (u < ALWAYS_SUGGESTED_ASPECTS) return [false, 0, u]
    return [true, -fit(aspect), u]
  }

  const suggested = [...ASPECTS]
    .sort((a, b) => compareRank(rank(a), rank(b)))
    .slice(0, SUGGESTED_ASPECTS_PER_FILM)
  const suggestedSet = new Set(suggested.map((a) => a.id))

  return [
    ...suggested.map((aspect) => ({
      aspect,
      group: 'suggested' as const,
      fits: usual(aspect) >= ALWAYS_SUGGESTED_ASPECTS && fit(aspect) > 0,
    })),
    ...ASPECTS.filter((a) => !suggestedSet.has(a.id)).map((aspect) => ({
      aspect,
      group: 'more' as const,
      fits: false,
    })),
  ]
}
