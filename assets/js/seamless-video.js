function initSeamlessVideo(videoList) {
  const videos = [...videoList];
  if (videos.length !== 2) return;

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const [firstVideo, standbyVideo] = videos;
  const fadeSeconds = 0.6;
  let active = 0;
  let swapping = false;
  let onScreen = true;

  function canPlay() {
    return onScreen && !document.hidden && !motion.matches;
  }

  function syncPlayback() {
    if (canPlay()) videos[active].play().catch(() => {});
    else videos.forEach((video) => video.pause());
  }

  function showFirstVideo() {
    firstVideo.classList.add("is-active");
  }

  if (!firstVideo.paused && firstVideo.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
    showFirstVideo();
  } else {
    firstVideo.addEventListener("playing", showFirstVideo, { once: true });
  }

  async function swap() {
    if (swapping || !canPlay()) return;
    swapping = true;
    const current = videos[active];
    const next = videos[1 - active];
    next.currentTime = 0;

    try {
      await next.play();
    } catch {
      swapping = false;
      return;
    }
    if (!canPlay()) {
      next.pause();
      swapping = false;
      return;
    }

    next.classList.add("is-active", "is-front");
    current.classList.remove("is-front");
    active = 1 - active;

    setTimeout(() => {
      current.classList.remove("is-active");
      current.pause();
      current.currentTime = 0;
      swapping = false;
    }, fadeSeconds * 1000 + 100);
  }

  function tick() {
    const { duration, currentTime } = videos[active];
    if (duration && duration - currentTime <= fadeSeconds) swap();
    requestAnimationFrame(tick);
  }

  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    syncPlayback();
  }).observe(firstVideo.parentElement);

  motion.addEventListener("change", syncPlayback);
  document.addEventListener("visibilitychange", syncPlayback);
  videos.forEach((video) => video.addEventListener("ended", swap));
  syncPlayback();
  requestAnimationFrame(tick);

  return () => {
    // Let the visible clip build a buffer before loading the next loop.
    function preloadStandby() {
      if (!firstVideo.duration || firstVideo.currentTime < Math.min(4, firstVideo.duration / 2)) return;
      firstVideo.removeEventListener("timeupdate", preloadStandby);
      standbyVideo.preload = "auto";
      standbyVideo.load();
    }

    firstVideo.addEventListener("timeupdate", preloadStandby);
    preloadStandby();
  };
}
