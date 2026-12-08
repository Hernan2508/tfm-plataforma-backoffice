export function revealFocusedControl(target: HTMLElement) {
  let region = target.parentElement;
  while (region && region !== document.body) {
    if (
      region.scrollWidth > region.clientWidth &&
      /^(auto|scroll)$/.test(getComputedStyle(region).overflowX)
    ) {
      const bounds = region.getBoundingClientRect();
      const control = target.getBoundingClientRect();
      const left = bounds.left + region.clientLeft;
      const right = left + region.clientWidth;
      const offset =
        control.left < left + 8
          ? control.left - left - 8
          : control.right > right - 8
            ? control.right - right + 8
            : 0;
      if (offset)
        region.scrollLeft = Math.max(
          0,
          Math.min(
            region.scrollWidth - region.clientWidth,
            region.scrollLeft + offset,
          ),
        );
      return;
    }
    region = region.parentElement;
  }
}
