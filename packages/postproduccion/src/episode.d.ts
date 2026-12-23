declare module '@episode' {
  const Scene: import('react').ComponentType<Record<string, unknown>>;
  export default Scene;
}

declare module '@presenter-art' {
  const Art: import('react').ComponentType<import('./PresenterArt').PresenterArtProps>;
  export default Art;
}
