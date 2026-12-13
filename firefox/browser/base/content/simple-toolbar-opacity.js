/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

{
  const OPACITY_PREF = "simple.theme.transparent-toolbar.opacity";

  const updateToolbarOpacity = () => {
    let opacity = Services.prefs.getIntPref(OPACITY_PREF, 55);
    let urlbarOpacity = Math.min(100, opacity + 15);
    let style = document.documentElement.style;
    style.setProperty("--simple-toolbar-opacity", opacity + "%");
    style.setProperty("--toolbar-opacity", opacity + "%");
    style.setProperty("--simple-urlbar-opacity", urlbarOpacity + "%");
    style.setProperty("--urlbar-opacity", urlbarOpacity + "%");
  };

  updateToolbarOpacity();
  Services.prefs.addObserver(OPACITY_PREF, updateToolbarOpacity);
  window.addEventListener(
    "unload",
    () => Services.prefs.removeObserver(OPACITY_PREF, updateToolbarOpacity),
    { once: true }
  );
}
