/** My taste's three views, listed in the app sidebar. */
export const TASTE_VIEWS = [
  { id: 'all', to: '/taste', label: 'Your ratings', summary: 'Every film you rated, with filters and search' },
  { id: 'divergent', to: '/taste/grain', label: 'Against the grain', summary: 'Films where you disagreed with most viewers' },
  { id: 'people', to: '/taste/people', label: 'Directors & Cast', summary: 'Favourite people and the ones your taste follows' },
] as const
