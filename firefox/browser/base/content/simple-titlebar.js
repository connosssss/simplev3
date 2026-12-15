/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

{
  const updateTitlebarLabel = () => {
    let label = document.getElementById("simple-titlebar-label");
    let tab = window.gBrowser?.selectedTab;
    if (!label || !tab) {
      return;
    }
    let title = tab.label || "";
    if (label.textContent != title) {
      label.textContent = title;
    }
  };

  const onTabAttrModified = event => {
    if (event.target == window.gBrowser?.selectedTab) {
      updateTitlebarLabel();
    }
  };

  window.addEventListener("load", updateTitlebarLabel, { once: true });
  window.addEventListener("TabSelect", updateTitlebarLabel);
  window.addEventListener("TabAttrModified", onTabAttrModified);
}
