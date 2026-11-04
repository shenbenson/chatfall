const RESERVED_PATHS = new Set([
  'directory', 'downloads', 'following', 'friends', 'inventory', 'jobs', 'login', 'messages', 'moderator',
  'payments', 'prime', 'search', 'settings', 'signup', 'store', 'subscriptions', 'turbo', 'videos', 'wallet',
]);

/** The channel whose live player this URL shows, or null for pages with no live stream of their own. */
export function channelFromPath(pathname: string): string | null {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length !== 1) return null;
  const login = parts[0]!.toLowerCase();
  return !RESERVED_PATHS.has(login) && /^[a-z0-9_]{1,25}$/.test(login) ? login : null;
}

export interface PlayerParts {
  root: HTMLElement;
  container: HTMLElement;
  video: HTMLVideoElement;
  /** Our overlay goes right before this, so Twitch's controls stay on top of the comments. */
  overlayAnchor: Element | null;
  /** The anchor's real parent, which sits a few levels below the container on live pages. */
  overlayParent: HTMLElement;
}

export function findPlayer(): PlayerParts | null {
  for (const root of document.querySelectorAll<HTMLElement>('[data-a-target="video-player"]')) {
    // Offline channel pages autoplay old content in a carousel player, which isn't live chat's stream.
    const type = root.getAttribute('data-a-player-type') ?? '';
    if (/carousel|clips|vod/.test(type)) continue;
    const container = root.querySelector<HTMLElement>('.video-player__container');
    const video = root.querySelector('video');
    if (container && video) {
      const overlayAnchor = container.querySelector('.video-player__overlay');
      const overlayParent = overlayAnchor?.parentElement ?? container;
      return { root, container, video, overlayAnchor, overlayParent };
    }
  }
  return null;
}

/** Twitch's control bar. Its `data-a-visible` turns "false" when the player UI hides after a few idle seconds. */
export function findControlBar(root: HTMLElement): HTMLElement | null {
  return root.querySelector<HTMLElement>('[data-a-target="player-controls"]');
}

export function findControlsGroup(root: HTMLElement): HTMLElement | null {
  return root.querySelector<HTMLElement>('.player-controls__right-control-group');
}
