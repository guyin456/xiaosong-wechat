// Smart navigation helpers so back gestures always return to the expected prior screen
// and never build duplicate circular page stacks (e.g. Family -> Overview -> Family).

function normalizeRoute(url) {
  return String(url || '').split('?')[0].replace(/^\//, '');
}

function goOrBack(url, opts = {}) {
  const target = normalizeRoute(url);
  if (typeof getCurrentPages === 'function' && target) {
    const stack = getCurrentPages() || [];
    for (let i = stack.length - 2; i >= 0; i--) {
      const route = normalizeRoute(stack[i]?.route || stack[i]?.__route__ || '');
      if (route === target) {
        const delta = stack.length - 1 - i;
        if (typeof opts.beforeBack === 'function') opts.beforeBack(stack[i]);
        return wx.navigateBack({ delta });
      }
    }
  }
  return wx.navigateTo({ url, ...opts });
}

function syncBackGuard(page, active) {
  const next = !!active;
  if (page.data.backGuard !== next) page.setData({ backGuard: next });
}

function rearmBackGuard(page, stillActive) {
  page.setData({ backGuard: false }, () => {
    if (stillActive) {
      if (typeof wx.nextTick === 'function') wx.nextTick(() => page.setData({ backGuard: true }));
      else page.setData({ backGuard: true });
    }
  });
}

module.exports = { goOrBack, normalizeRoute, syncBackGuard, rearmBackGuard };
