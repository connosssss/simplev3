/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

/**
 * Tab stacks are folders of tabs. A stack has its own ID and every tab in it
 * is an equal member. Stacks can hold other stacks.
 *
 * Each tab stores the IDs of the stacks it is in, outermost first, so the
 * stack tree is rebuilt from the tabs alone. A stack's name and collapsed
 * state are copied onto every tab in it, so they survive session restore,
 * closing tabs and moving tabs around.
 *
 * The tabs of a stack, nested stacks included, are kept next to each other
 * in the tab strip.
 *
 * An "item" is either a tab, `{ tab }`, or a whole stack, `{ stackId }`.
 */
var TabStacks = {
  PATH_KEY: "tab-stack.path",
  META_KEY: "tab-stack.meta",
  LEGACY_STACK_KEY: "tab-stack",
  LEGACY_PARENT_KEY: "tab-stack.parent",
  LEGACY_TAB_ID_KEY: "tab-stack.id",
  LEGACY_COLLAPSED_KEY: "tab-stack.collapsed",
  LEGACY_LAST_SELECTED_KEY: "tab-stack.last-selected",
  LEGACY_NAME_KEY: "tab-stack.name",
  TAB_DROP_TYPE: "application/x-moz-tabbrowser-tab",

  get SessionStore() {
    return window.SessionStore;
  },

  init() {
    if (this._initialized) {
      return;
    }
    this._initialized = true;
    this._removeListeners = [];
    this._mutationDepth = 0;
    this._touched = null;
    this._pendingNormalize = new Set();
    this.menu = document.getElementById("tabContextMenu");
    this.migrateLegacyStacks();

    let listen = (target, type, handler, capture = false) => {
      let bound = handler.bind(this);
      target.addEventListener(type, bound, capture);
      this._removeListeners.push(() =>
        target.removeEventListener(type, bound, capture)
      );
    };
    let tabContainer = gBrowser.tabContainer;
    listen(tabContainer, "TabOpen", this._onTabOpen);
    listen(tabContainer, "TabClose", this._onTabClose);
    listen(tabContainer, "TabSelect", this._onTabSelect);
    listen(tabContainer, "TabPinned", this._onTabPinned);
    listen(tabContainer, "TabMove", this.refresh);
    listen(tabContainer, "TabAttrModified", this._onTabAttrModified);
    listen(tabContainer, "mousedown", this._onTabMouseDown, true);
    listen(tabContainer, "click", this._onTabCloseClick, true);
    listen(tabContainer, "dblclick", this._onTabDblClick, true);
    listen(tabContainer, "dragover", this._onTabStripDragOver, true);
    listen(tabContainer, "dragleave", this._onTabStripDragLeave, true);
    listen(tabContainer, "drop", this._onTabStripDrop, true);
    listen(window, "mouseup", this._onTabMouseUp, true);
    listen(window, "dragstart", this._onDragStart, true);
    listen(window, "dragend", this._onDragEnd, true);
    listen(window, "SSWindowRestored", this.sessionRestored);
    listen(this.menu, "popupshowing", this._onPopupShowing);
    this.refresh();
  },

  uninit() {
    if (!this._initialized) {
      return;
    }
    for (let remove of this._removeListeners) {
      remove();
    }
    this._removeListeners = [];
    this._initialized = false;
  },

  sessionRestored() {
    this.migrateLegacyStacks();
    this.refresh();
  },

  _onTabOpen(event) {
    let tab = event.target;
    let callback = this._onNextTabOpen;
    this._onNextTabOpen = null;
    if (callback) {
      this._mutate(() => callback(tab));
      return;
    }

    let source = tab.openerTab;
    if (
      source &&
      source != tab &&
      !tab.pinned &&
      !source.closing &&
      source.ownerGlobal == window
    ) {
      let sourcePath = this.pathOf(source);
      if (sourcePath.length && !this.pathOf(tab).length) {
        this._mutate(() => {
          this._setPath(tab, sourcePath, this._captureMeta(sourcePath));
          this._touch(sourcePath);
          this._repairPlacement(tab, true);
        });
        return;
      }
    }

    // Session restore fills in a reopened tab's stack after TabOpen.
    queueMicrotask(() => {
      if (this._initialized && !tab.closing && tab.isConnected) {
        this._mutate(() => this._repairPlacement(tab));
      }
    });
    this.refresh();
  },

  _onTabClose(event) {
    // The tabs closing together are all marked as closing before the stacks
    // they leave are checked, so closing a whole stack doesn't ungroup it
    // tab by tab.
    for (let id of this._readPath(event.target)) {
      this._pendingNormalize.add(id);
    }
    if (!this._normalizeQueued) {
      this._normalizeQueued = true;
      queueMicrotask(() => {
        this._normalizeQueued = false;
        let ids = [...this._pendingNormalize];
        this._pendingNormalize.clear();
        if (this._initialized && ids.length) {
          this._mutate(() => this._touch(ids));
        }
      });
    }
    this.refresh();
  },

  _onTabPinned(event) {
    let tab = event.target;
    let path = this._readPath(tab, true);
    if (path.length) {
      this._mutate(() => {
        this._touch(path);
        this._setPath(tab, []);
      });
    }
  },

  _onTabSelect(event) {
    if (this._isDraggingTab || this._mouseDownOnTab) {
      return;
    }
    this.expandStack(event.target);
    this.refresh();
  },

  _onTabAttrModified(event) {
    if (event.detail?.changed?.includes("label")) {
      this._updateFolderLabel(event.target);
    }
    if (this._isDraggingTab || this._mouseDownOnTab) {
      return;
    }
    this.renderStackBars();
  },

  _onPopupShowing(event) {
    if (event.target == this.menu) {
      this.updateMenu();
    }
  },

  _onTabMouseDown(event) {
    if (event.button === 0 && event.target.closest("tab, .tabbrowser-tab")) {
      this._mouseDownOnTab = true;
    }
  },

  _onTabMouseUp() {
    if (this._mouseDownOnTab) {
      this._mouseDownOnTab = false;
      this.expandStack(gBrowser.selectedTab);
      this.refresh();
    }
  },

  // The X on a folder closes every tab in that stack.
  _onTabCloseClick(event) {
    if (event.button !== 0 || event.detail > 1) {
      return;
    }
    let closeButton = event.originalTarget?.closest?.(".tab-close-button");
    if (!closeButton) {
      return;
    }
    let tab = closeButton.closest("tab, .tabbrowser-tab");
    if (!tab || tab.closing || tab.classList.contains("tab-stack-tab")) {
      return;
    }
    let tabsToClose = tab.multiselected ? gBrowser.selectedTabs : [tab];
    if (!tabsToClose.some(candidate => candidate.stackFolderId)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.closeItems(
      tabsToClose.map(candidate => this._visibleItemOf(candidate))
    );
    // Same double-click protection Firefox applies after a normal close.
    gBrowser.tabContainer._blockDblClick = true;
  },

  _onTabDblClick(event) {
    if (event.button !== 0 || event.target.closest(".tab-close-button")) {
      return;
    }
    let tab = event.target.closest("tab, .tabbrowser-tab");
    if (!tab?.stackFolderId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.startRenameStack(tab.stackFolderId, tab);
  },

  _onDragStart(event) {
    this._mouseDownOnTab = false;
    let tab = event.target?.closest?.("tab, .tabbrowser-tab");
    let stackTab = event.target?.closest?.(".tab-stack-tab");
    if (this._draggedItem || tab || stackTab) {
      this._isDraggingTab = true;
    }
    if (tab && !stackTab) {
      this._draggedExternalTab = tab;
    }
  },

  _onDragEnd() {
    this._resetDragState();
    this._clearTabStripDropIndicator();
    this._clearStackBarIndicators(document, true);
    this.refresh();
  },

  _stripTabAt(event) {
    return event.target?.closest?.("tab, .tabbrowser-tab") || null;
  },

  _shouldHandleStripDrag(item, targetTab) {
    return (
      !!this._draggedItem ||
      !!item.stackId ||
      this.isStacked(item.tab) ||
      (!!targetTab && this.isStacked(targetTab))
    );
  },

  _stripDropTarget(event) {
    let element = this._stripTabAt(event);
    if (!element) {
      let lastTab = this.tabs().findLast(tab => !tab.pinned);
      return lastTab
        ? { target: this._visibleItemOf(lastTab), zone: "after", element: null }
        : null;
    }
    let target = this._visibleItemOf(element);
    let zone = this._dropZone(
      event,
      element,
      !!target.stackId,
      this._isVertical()
    );
    return { target, zone, element };
  },

  _onTabStripDragOver(event) {
    if (!this.isTabDrag(event)) {
      return;
    }
    let item = this.getDraggedItem(event);
    if (!item || !this._shouldHandleStripDrag(item, this._stripTabAt(event))) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    this._updateTabStripDropIndicator(event, this._stripDropTarget(event));
  },

  _onTabStripDragLeave(event) {
    if (
      event.relatedTarget &&
      !gBrowser.tabContainer.contains(event.relatedTarget)
    ) {
      this._clearTabStripDropIndicator();
    }
  },

  _onTabStripDrop(event) {
    if (!this.isTabDrag(event)) {
      return;
    }
    let item = this.getDraggedItem(event);
    if (!item || !this._shouldHandleStripDrag(item, this._stripTabAt(event))) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this._clearTabStripDropIndicator();

    let drop = this._stripDropTarget(event);
    if (drop) {
      this.dropItem(item, drop.target, drop.zone);
    }
    this._resetDragState();
    this.refresh();
  },

  _isHorizontal() {
    return gBrowser.tabContainer.getAttribute("orient") == "horizontal";
  },

  _isVertical() {
    return gBrowser.tabContainer.getAttribute("orient") == "vertical";
  },

  /**
   * @returns {"before"|"after"|"into"} Where a drop lands relative to element.
   *   The middle of a folder drops into it.
   */
  _dropZone(event, element, allowInto, vertical = false) {
    let rect = element.getBoundingClientRect();
    let fraction = vertical
      ? (event.clientY - rect.top) / rect.height
      : (event.clientX - rect.left) / rect.width;
    if (allowInto) {
      if (fraction < 0.25) {
        return "before";
      }
      return fraction > 0.75 ? "after" : "into";
    }
    return fraction < 0.5 ? "before" : "after";
  },

  _resetDragState() {
    this._draggedItem = null;
    this._draggedExternalTab = null;
    this._isDraggingTab = false;
    this._mouseDownOnTab = false;
  },

  _clearStackBarIndicators(scope, includeDragging = false) {
    for (let button of scope.querySelectorAll(".tab-stack-tab")) {
      button.removeAttribute("stack-drop-before");
      button.removeAttribute("stack-drop-after");
      button.removeAttribute("stack-drop-into");
      if (includeDragging) {
        button.removeAttribute("stack-dragging");
      }
    }
  },

  _clearTabStripDropIndicator() {
    let indicator = gBrowser.tabContainer._tabDropIndicator;
    if (indicator) {
      indicator.hidden = true;
    }
    for (let tab of gBrowser.tabContainer.querySelectorAll(
      "[stack-drop-into]"
    )) {
      tab.removeAttribute("stack-drop-into");
    }
  },

  _updateTabStripDropIndicator(event, drop) {
    let indicator = gBrowser.tabContainer._tabDropIndicator;
    let arrowScrollbox = gBrowser.tabContainer.arrowScrollbox;
    this._clearTabStripDropIndicator();
    if (!drop || !indicator || !arrowScrollbox) {
      return;
    }
    if (drop.zone == "into") {
      drop.element.toggleAttribute("stack-drop-into", true);
      return;
    }

    let isVertical = this._isVertical();
    let rect = arrowScrollbox.getBoundingClientRect();
    let edgeTab =
      drop.element ||
      this.tabs().findLast(
        tab => !tab.pinned && getComputedStyle(tab).display != "none"
      );
    let edge = 0;
    if (edgeTab) {
      let tabRect = edgeTab.getBoundingClientRect();
      let before = drop.zone == "before";
      if (isVertical) {
        edge = (before ? tabRect.top : tabRect.bottom) - rect.top;
      } else {
        edge = (before ? tabRect.left : tabRect.right) - rect.left;
      }
    }

    indicator.hidden = false;
    indicator.style.transform = isVertical
      ? `translateY(${Math.round(edge)}px)`
      : `translateX(${Math.round(edge)}px)`;
  },

  isTabDrag(event) {
    if (this._draggedItem || this._draggedExternalTab) {
      return true;
    }
    return !!event?.dataTransfer?.types?.includes(this.TAB_DROP_TYPE);
  },

  getDraggedItem(event) {
    if (this._draggedItem) {
      return this._draggedItem;
    }
    let tab = this._draggedExternalTab;
    if (!tab) {
      try {
        tab = event?.dataTransfer?.mozGetDataAt(this.TAB_DROP_TYPE, 0) || null;
      } catch (e) {
        tab = null;
      }
    }
    if (!tab || tab.ownerGlobal != window || tab.closing || tab.pinned) {
      return null;
    }
    return this._visibleItemOf(tab);
  },

  tabs() {
    return [...gBrowser.tabs].filter(tab => !tab.closing);
  },

  _newStackId() {
    return Services.uuid.generateUUID().toString();
  },

  _readPath(tab, includePinned = false) {
    if (!includePinned && tab.pinned) {
      return [];
    }
    let value = this.SessionStore.getCustomTabValue(tab, this.PATH_KEY);
    return value ? [...new Set(value.split("/").filter(Boolean))] : [];
  },

  _readMeta(tab) {
    let value = this.SessionStore.getCustomTabValue(tab, this.META_KEY);
    if (!value) {
      return {};
    }
    try {
      let meta = JSON.parse(value);
      return meta && typeof meta == "object" ? meta : {};
    } catch (e) {
      return {};
    }
  },

  _writeMeta(tab, meta) {
    if (Object.keys(meta).length) {
      this.SessionStore.setCustomTabValue(
        tab,
        this.META_KEY,
        JSON.stringify(meta)
      );
    } else {
      this.SessionStore.deleteCustomTabValue(tab, this.META_KEY);
    }
  },

  /**
   * Puts a tab in the stacks of path, outermost first. Only the stack data of
   * those stacks stays on the tab.
   *
   * @param {MozTabbrowserTab} tab
   * @param {string[]} path
   * @param {Map<string, object>} [metas] Stack data to copy onto the tab,
   *   by stack ID. Stacks missing from it keep the data the tab already has.
   */
  _setPath(tab, path, metas = null) {
    if (path.length) {
      this.SessionStore.setCustomTabValue(tab, this.PATH_KEY, path.join("/"));
    } else {
      this.SessionStore.deleteCustomTabValue(tab, this.PATH_KEY);
    }
    let oldMeta = this._readMeta(tab);
    let meta = {};
    for (let id of path) {
      let entry = metas?.get(id) || oldMeta[id];
      if (entry && Object.keys(entry).length) {
        meta[id] = entry;
      }
    }
    this._writeMeta(tab, meta);
  },

  _buildIndex() {
    let tabs = this.tabs();
    let order = new Map();
    let paths = new Map();
    let stacks = new Map();
    tabs.forEach((tab, index) => {
      order.set(tab, index);
      let path = this._readPath(tab);
      paths.set(tab, path);
      path.forEach((id, depth) => {
        let stack = stacks.get(id);
        if (!stack) {
          stack = {
            id,
            parentId: depth ? path[depth - 1] : null,
            depth,
            tabs: [],
            directTabs: [],
            children: [],
          };
          stacks.set(id, stack);
          if (stack.parentId) {
            stacks.get(stack.parentId).children.push(id);
          }
        }
        stack.tabs.push(tab);
        if (depth == path.length - 1) {
          stack.directTabs.push(tab);
        }
      });
    });
    return { tabs, order, paths, stacks, metas: new Map() };
  },

  /**
   * Runs callback with a lookup table of the stack tree, so that the many
   * lookups made while rendering don't each scan every tab. The stacks must
   * not change while the callback runs.
   */
  _withIndex(callback) {
    if (this._index) {
      return callback();
    }
    this._index = this._buildIndex();
    try {
      return callback();
    } finally {
      this._index = null;
    }
  },

  _idx() {
    return this._index || this._buildIndex();
  },

  /**
   * @returns {string[]} The IDs of the stacks the tab is in, outermost first.
   */
  pathOf(tab) {
    if (!tab) {
      return [];
    }
    return this._index?.paths.get(tab) || this._readPath(tab);
  },

  stackOf(tab) {
    return this.pathOf(tab).at(-1) || null;
  },

  topLevelStackId(tab) {
    return this.pathOf(tab)[0] || null;
  },

  isStacked(tab) {
    return !!tab && this.pathOf(tab).length > 0;
  },

  stackExists(id) {
    return !!id && this._idx().stacks.has(id);
  },

  /**
   * @returns {MozTabbrowserTab[]} Every tab in the stack, nested stacks
   *   included, in tab order.
   */
  stackTabs(id) {
    return [...(this._idx().stacks.get(id)?.tabs || [])];
  },

  directTabs(id) {
    return [...(this._idx().stacks.get(id)?.directTabs || [])];
  },

  parentStack(id) {
    return this._idx().stacks.get(id)?.parentId || null;
  },

  /**
   * @returns {string[]} The stack's ancestors, outermost first, then itself.
   */
  stackPath(id) {
    let idx = this._idx();
    let stack = idx.stacks.get(id);
    if (!stack) {
      return [];
    }
    return idx.paths.get(stack.tabs[0]).slice(0, stack.depth + 1);
  },

  stackItems(id) {
    let idx = this._idx();
    let stack = idx.stacks.get(id);
    if (!stack) {
      return [];
    }
    let items = [
      ...stack.directTabs.map(tab => ({ tab, first: tab })),
      ...stack.children.map(stackId => ({
        stackId,
        first: idx.stacks.get(stackId).tabs[0],
      })),
    ];
    items.sort((a, b) => idx.order.get(a.first) - idx.order.get(b.first));
    return items.map(({ tab, stackId }) => (tab ? { tab } : { stackId }));
  },

  _containerOf(item) {
    if (item.stackId) {
      return this.stackPath(item.stackId).slice(0, -1);
    }
    return this.pathOf(item.tab);
  },

  _itemTabs(item) {
    return item.stackId ? this.stackTabs(item.stackId) : [item.tab];
  },

  _asItem(tabOrItem) {
    return tabOrItem?.localName == "tab" ? { tab: tabOrItem } : tabOrItem;
  },

  _sameItem(a, b) {
    return a.stackId ? a.stackId == b.stackId : !!a.tab && a.tab == b.tab;
  },

  /**
   * @returns {object} What a tab stands for in the tab strip: the folder it
   *   is shown as, or the tab itself.
   */
  _visibleItemOf(tab) {
    let path = this.pathOf(tab);
    if (!path.length) {
      return { tab };
    }
    if (this._isHorizontal()) {
      return { stackId: path[0] };
    }
    let collapsed = path.find(id => this.isCollapsed(id));
    return collapsed ? { stackId: collapsed } : { tab };
  },

  /**
   * @returns {MozTabbrowserTab|null} The stack's selected tab, or else the one
   *   used most recently.
   */
  activeTab(id) {
    let tabs = this.stackTabs(id);
    let active = tabs.find(tab => tab.selected);
    if (active) {
      return active;
    }
    for (let tab of tabs) {
      if (!active || tab.lastAccessed > active.lastAccessed) {
        active = tab;
      }
    }
    return active || null;
  },

  _stackMeta(id) {
    let cache = this._index?.metas;
    if (cache?.has(id)) {
      return cache.get(id);
    }
    let meta = {};
    for (let tab of this.stackTabs(id)) {
      let entry = this._readMeta(tab)[id];
      if (entry) {
        meta = entry;
        break;
      }
    }
    cache?.set(id, meta);
    return meta;
  },

  _captureMeta(ids) {
    let metas = new Map();
    for (let id of ids) {
      metas.set(id, { ...this._stackMeta(id) });
    }
    return metas;
  },

  _updateStackMeta(id, changes) {
    for (let tab of this.stackTabs(id)) {
      let meta = this._readMeta(tab);
      let entry = { ...meta[id], ...changes };
      for (let key of Object.keys(entry)) {
        if (entry[key] === undefined || entry[key] === false) {
          delete entry[key];
        }
      }
      if (Object.keys(entry).length) {
        meta[id] = entry;
      } else {
        delete meta[id];
      }
      this._writeMeta(tab, meta);
    }
  },

  isCollapsed(id) {
    return !!id && !!this._stackMeta(id).collapsed;
  },

  setCollapsed(id, collapsed) {
    if (this.stackExists(id) && this.isCollapsed(id) != !!collapsed) {
      this._updateStackMeta(id, { collapsed: !!collapsed });
    }
  },

  toggle(id) {
    if (!this.stackExists(id)) {
      return;
    }
    this.setCollapsed(id, !this.isCollapsed(id));
    this.refresh();
  },

  expandStack(tab) {
    for (let id of this.pathOf(tab)) {
      this.setCollapsed(id, false);
    }
  },

  stackName(id) {
    let customName = this._stackMeta(id).name;
    if (customName?.trim()) {
      return customName.trim();
    }
    let ids = [...this._idx().stacks.keys()];
    return `Stack ${ids.indexOf(id) + 1}`;
  },

  setStackName(id, name) {
    if (!this.stackExists(id)) {
      return;
    }
    this._updateStackMeta(id, { name: (name || "").trim() || undefined });
  },

  /**
   * Groups changes to the stacks. Once the outermost call finishes, stacks
   * left with fewer than two tabs or stacks are ungrouped and the tab bar is
   * redrawn.
   */
  _mutate(callback) {
    if (!this._mutationDepth) {
      this._touched = new Set();
    }
    this._mutationDepth++;
    try {
      return callback();
    } finally {
      this._mutationDepth--;
      if (!this._mutationDepth) {
        let touched = this._touched;
        this._touched = null;
        this._normalize(touched);
        this.refresh();
      }
    }
  },

  _touch(ids) {
    for (let id of ids) {
      this._touched?.add(id);
    }
  },

  _normalize(ids) {
    let pending = new Set(ids);
    while (pending.size) {
      let idx = this._buildIndex();
      let lonely = null;
      for (let id of pending) {
        let stack = idx.stacks.get(id);
        if (!stack) {
          pending.delete(id);
        } else if (stack.directTabs.length + stack.children.length < 2) {
          lonely = stack;
          break;
        }
      }
      if (!lonely) {
        return;
      }
      pending.delete(lonely.id);
      if (lonely.parentId) {
        pending.add(lonely.parentId);
      }
      for (let tab of lonely.tabs) {
        this._setPath(
          tab,
          idx.paths.get(tab).filter(id => id != lonely.id)
        );
      }
    }
  },

  /**
   * Moves tabs next to ref. ref may be one of the moving tabs, in which case
   * the tabs gather where ref is.
   */
  _placeTabs(moving, ref, before) {
    let all = this.tabs().filter(tab => !tab.pinned);
    let movingSet = new Set(moving);
    moving = all.filter(tab => movingSet.has(tab));
    if (!moving.length || !ref) {
      return;
    }
    if (!movingSet.has(ref)) {
      if (before) {
        gBrowser.moveTabsBefore(moving, ref);
      } else {
        gBrowser.moveTabsAfter(moving, ref);
      }
      return;
    }
    let index = all.indexOf(ref);
    let earlier = all.slice(0, index).findLast(tab => !movingSet.has(tab));
    let later = all.slice(index + 1).find(tab => !movingSet.has(tab));
    if (before ? earlier : !later) {
      if (earlier) {
        gBrowser.moveTabsAfter(moving, earlier);
      }
    } else if (later) {
      gBrowser.moveTabsBefore(moving, later);
    }
  },

  /**
   * Moves a tab or a stack into the stack at the end of destPath, or out of
   * every stack when destPath is empty.
   *
   * @param {object} item
   * @param {string[]} destPath
   * @param {MozTabbrowserTab} [ref] The tab to place the item next to;
   *   defaults to the end of the destination stack.
   * @param {boolean} [before]
   * @returns {boolean} Whether the item could be moved there.
   */
  _moveItem(item, destPath, ref = null, before = false) {
    let idx = this._buildIndex();
    let moving;
    let newPath;
    if (item.stackId) {
      let stack = idx.stacks.get(item.stackId);
      if (!stack || destPath.includes(item.stackId)) {
        return false;
      }
      moving = stack.tabs;
      newPath = tab => [...destPath, ...idx.paths.get(tab).slice(stack.depth)];
    } else {
      let tab = item.tab;
      if (!tab || tab.pinned || tab.closing || !idx.order.has(tab)) {
        return false;
      }
      moving = [tab];
      newPath = () => destPath;
    }

    if (!ref && destPath.length) {
      ref = idx.stacks
        .get(destPath.at(-1))
        ?.tabs.findLast(tab => !moving.includes(tab));
    }

    let metas = this._captureMeta(destPath);
    for (let tab of moving) {
      this._touch(idx.paths.get(tab));
      this._setPath(tab, newPath(tab), metas);
    }
    this._touch(destPath);
    if (ref) {
      this._placeTabs(moving, ref, before);
    }
    return true;
  },

  /**
   * Moves a new tab out of a stack it was opened in the middle of but doesn't
   * belong to, or, when it just joined a stack, next to the rest of it.
   */
  _repairPlacement(tab, joined = false) {
    let idx = this._buildIndex();
    let index = idx.order.get(tab);
    if (index === undefined || tab.pinned) {
      return;
    }
    let path = idx.paths.get(tab);
    let prevPath = index > 0 ? idx.paths.get(idx.tabs[index - 1]) : [];
    let nextPath =
      index < idx.tabs.length - 1 ? idx.paths.get(idx.tabs[index + 1]) : [];
    let ownStack = path.at(-1);
    let others = ownStack
      ? idx.stacks.get(ownStack).tabs.filter(other => other != tab)
      : [];

    let split = null;
    for (let depth = 0; depth < prevPath.length; depth++) {
      if (prevPath[depth] != nextPath[depth]) {
        break;
      }
      if (path[depth] != prevPath[depth]) {
        split = prevPath[depth];
        break;
      }
    }
    let awayFromStack =
      joined &&
      others.length &&
      !prevPath.includes(ownStack) &&
      !nextPath.includes(ownStack);

    let ref = null;
    if (split || awayFromStack) {
      ref = others.length ? others.at(-1) : idx.stacks.get(split).tabs.at(-1);
    }
    if (ref) {
      gBrowser.moveTabsAfter([tab], ref);
    }
  },

  moveItem(item, destPath, ref = null, before = false) {
    return this._mutate(() => this._moveItem(item, destPath, ref, before));
  },

  /**
   * Moves a tab or stack into a stack.
   *
   * @param {MozTabbrowserTab|object} tabOrItem
   * @param {string} stackId
   * @param {MozTabbrowserTab} [ref] The tab to place it next to; defaults to
   *   the end of the stack.
   * @param {boolean} [before]
   */
  addToStack(tabOrItem, stackId, ref = null, before = false) {
    if (!this.stackExists(stackId)) {
      return false;
    }
    let item = this._asItem(tabOrItem);
    return this.moveItem(item, this.stackPath(stackId), ref, before);
  },

  dropItem(item, target, zone) {
    if (this._sameItem(item, target)) {
      return false;
    }
    if (zone == "into" && target.stackId) {
      return this.addToStack(item, target.stackId);
    }
    let tabs = this._itemTabs(target);
    let before = zone == "before";
    return this.moveItem(
      item,
      this._containerOf(target),
      before ? tabs[0] : tabs.at(-1),
      before
    );
  },

  _validItems(items) {
    let result = [];
    for (let item of items || []) {
      item = this._asItem(item);
      if (!item?.stackId && !item?.tab) {
        continue;
      }
      let valid = item.stackId
        ? this.stackExists(item.stackId)
        : !item.tab.pinned && !item.tab.closing;
      if (valid && !result.some(other => this._sameItem(other, item))) {
        result.push(item);
      }
    }
    // A tab or stack inside a chosen stack comes along with it.
    return result.filter(
      item =>
        !result.some(
          other =>
            other.stackId && this._containerOf(item).includes(other.stackId)
        )
    );
  },

  /**
   * Makes a new stack from tabs and stacks. It goes in the deepest stack that
   * holds all of them, where the first of them was.
   *
   * @param {Array<MozTabbrowserTab|object>} items
   * @returns {string|null} The new stack's ID.
   */
  createStack(items) {
    return this._mutate(() => {
      items = this._validItems(items);
      if (!items.length) {
        return null;
      }
      let idx = this._buildIndex();
      let first = item => this._itemTabs(item)[0];
      items.sort((a, b) => idx.order.get(first(a)) - idx.order.get(first(b)));

      let containers = items.map(item => this._containerOf(item));
      let prefix = containers[0];
      for (let container of containers) {
        let depth = 0;
        while (
          depth < prefix.length &&
          depth < container.length &&
          prefix[depth] == container[depth]
        ) {
          depth++;
        }
        prefix = prefix.slice(0, depth);
      }

      let anchorTab = first(items[0]);
      let anchorPath = idx.paths.get(anchorTab);
      let ref =
        anchorPath.length > prefix.length
          ? idx.stacks.get(anchorPath[prefix.length]).tabs[0]
          : anchorTab;
      let destPath = [...prefix, this._newStackId()];
      let before = true;
      for (let item of items) {
        this._moveItem(item, destPath, ref, before);
        ref = this._itemTabs(item).at(-1);
        before = false;
      }
      return destPath.at(-1);
    });
  },

  openTabInNewStack(tab) {
    if (!tab || tab.pinned || tab.closing) {
      return;
    }
    this._openTab(newTab => {
      this._moveItem({ tab: newTab }, this.pathOf(tab), tab, false);
      this.createStack([tab, newTab]);
    });
  },

  openTabInStack(stackId) {
    if (!this.stackExists(stackId)) {
      return;
    }
    this._openTab(newTab =>
      this._moveItem({ tab: newTab }, this.stackPath(stackId))
    );
  },

  _openTab(callback) {
    this._onNextTabOpen = callback;
    try {
      openTrustedLinkIn(BROWSER_NEW_TAB_URL, "tab", {
        relatedToCurrent: true,
        inBackground: false,
        skipTabAnimation: true,
      });
    } finally {
      this._onNextTabOpen = null;
    }
  },

  /**
   * Takes a tab or stack out of the stack holding it, into the stack around
   * that one.
   */
  removeFromStack(tabOrItem) {
    let item = this._asItem(tabOrItem);
    return this._mutate(() => {
      let container = this._containerOf(item);
      if (!container.length) {
        return false;
      }
      let moving = this._itemTabs(item);
      let ref = this.stackTabs(container.at(-1))
        .filter(tab => !moving.includes(tab))
        .at(-1);
      return this._moveItem(item, container.slice(0, -1), ref, false);
    });
  },

  dissolveStack(id) {
    this._mutate(() => {
      let idx = this._buildIndex();
      let stack = idx.stacks.get(id);
      if (!stack) {
        return;
      }
      this._touch(idx.paths.get(stack.tabs[0]).slice(0, stack.depth));
      for (let tab of stack.tabs) {
        this._setPath(
          tab,
          idx.paths.get(tab).filter(stackId => stackId != id)
        );
      }
    });
  },

  unstackItems(items) {
    this._mutate(() => {
      for (let item of this._validItems(items)) {
        if (item.stackId) {
          this.dissolveStack(item.stackId);
        } else {
          this.removeFromStack(item);
        }
      }
    });
    gBrowser.clearMultiSelectedTabs?.();
  },

  selectStack(id) {
    let tab = this.activeTab(id);
    if (!tab) {
      return;
    }
    for (let stackId of this.stackPath(id)) {
      this.setCollapsed(stackId, false);
    }
    gBrowser.selectedTab = tab;
    this.refresh();
  },

  closeItems(items) {
    let tabsToClose = new Set();
    for (let item of items) {
      for (let tab of this._itemTabs(item)) {
        if (tab && !tab.closing) {
          tabsToClose.add(tab);
        }
      }
    }
    if (tabsToClose.size) {
      gBrowser.removeTabs([...tabsToClose], { animate: true });
    }
  },

  /**
   * Converts stacks saved by older versions, where a stack belonged to a tab
   * that held the other tabs.
   */
  migrateLegacyStacks() {
    let legacyKeys = [
      this.LEGACY_STACK_KEY,
      this.LEGACY_PARENT_KEY,
      this.LEGACY_TAB_ID_KEY,
      this.LEGACY_COLLAPSED_KEY,
      this.LEGACY_LAST_SELECTED_KEY,
      this.LEGACY_NAME_KEY,
    ];
    let get = (tab, key) => this.SessionStore.getCustomTabValue(tab, key);
    let tabs = this.tabs();
    if (!tabs.some(tab => legacyKeys.some(key => get(tab, key)))) {
      return;
    }

    let byId = new Map();
    for (let tab of tabs) {
      let id = get(tab, this.LEGACY_TAB_ID_KEY);
      if (id) {
        byId.set(id, tab);
      }
    }
    let parentOf = tab => {
      let id = get(tab, this.LEGACY_PARENT_KEY);
      return (id && byId.get(id)) || null;
    };
    let holders = new Set(tabs.map(parentOf).filter(Boolean));

    let collapsedFlat = new Set(
      tabs
        .filter(tab => get(tab, this.LEGACY_COLLAPSED_KEY) == "true")
        .map(tab => get(tab, this.LEGACY_STACK_KEY))
        .filter(Boolean)
    );

    let plans = [];
    for (let tab of tabs) {
      let flatId = get(tab, this.LEGACY_STACK_KEY);
      let path = [];
      let metas = new Map();
      if (flatId) {
        path = [flatId];
        if (collapsedFlat.has(flatId)) {
          metas.set(flatId, { collapsed: true });
        }
      } else {
        let chain = [];
        let seen = new Set([tab]);
        for (
          let parent = parentOf(tab);
          parent && !seen.has(parent);
          parent = parentOf(parent)
        ) {
          seen.add(parent);
          chain.unshift(parent);
        }
        if (holders.has(tab)) {
          chain.push(tab);
        }
        for (let holder of chain) {
          let id = get(holder, this.LEGACY_TAB_ID_KEY);
          path.push(id);
          let meta = {};
          let name = get(holder, this.LEGACY_NAME_KEY);
          if (name?.trim()) {
            meta.name = name.trim();
          }
          if (get(holder, this.LEGACY_COLLAPSED_KEY) == "true") {
            meta.collapsed = true;
          }
          metas.set(id, meta);
        }
      }
      if (path.length && !tab.pinned && !this._readPath(tab).length) {
        plans.push({ tab, path, metas });
      }
    }

    this._mutate(() => {
      for (let { tab, path, metas } of plans) {
        this._setPath(tab, path, metas);
        this._touch(path);
      }
      for (let tab of tabs) {
        for (let key of legacyKeys) {
          this.SessionStore.deleteCustomTabValue(tab, key);
        }
      }
    });
  },

  _contextTarget() {
    let trigger = this.menu?.triggerNode;
    let button = trigger?.closest?.(".tab-stack-tab");
    if (button) {
      return button.stackId && this.stackExists(button.stackId)
        ? { stackId: button.stackId }
        : { tab: button.tab };
    }
    let tab = trigger?.closest?.("tab");
    if (tab) {
      return this._visibleItemOf(tab);
    }
    return TabContextMenu.contextTab
      ? { tab: TabContextMenu.contextTab }
      : null;
  },

  _buildMenuPlan() {
    let plan = {};
    let active = gBrowser.selectedTab;
    let activePath = active && !active.pinned ? this.pathOf(active) : [];
    let activeStack = activePath.at(-1) || null;

    if (TabContextMenu.multiselected) {
      let items = this._validItems(
        (TabContextMenu.contextTabs || []).map(tab => this._visibleItemOf(tab))
      );
      let containers = items.map(item => this._containerOf(item));
      let sameStack =
        containers.length &&
        containers[0].length &&
        containers.every(
          container => container.join("/") == containers[0].join("/")
        ) &&
        this.stackItems(containers[0].at(-1)).length == items.length;
      if (items.length >= 2 && !sameStack) {
        plan.stackSelected = {
          label: "Stack Selected Tabs",
          run: () => {
            this.createStack(items);
            gBrowser.clearMultiSelectedTabs?.();
          },
        };
      }
      if (items.some((item, i) => item.stackId || containers[i].length)) {
        plan.unstackSelected = {
          label: "Unstack Selected Tabs",
          run: () => this.unstackItems(items),
        };
      }
      return plan;
    }

    let item = this._contextTarget();
    if (!item || (item.tab && (item.tab.pinned || item.tab.closing))) {
      return plan;
    }
    let container = this._containerOf(item);
    let containerStack = container.at(-1) || null;
    let isActive = item.tab == active;
    let holdsActive = item.stackId && activePath.includes(item.stackId);

    if (isActive) {
      if (activeStack) {
        plan.stack = {
          label: "Create Nested Tab Stack",
          run: () => this.openTabInNewStack(item.tab),
        };
      }
    } else if (!holdsActive && active && !active.pinned) {
      if (activeStack && containerStack != activeStack) {
        plan.stack = {
          label: "Add to Active Tab Stack",
          run: () => this.addToStack(item, activeStack),
        };
      } else {
        plan.stack = {
          label: activeStack
            ? "Create Nested Tab Stack"
            : "Stack With Active Tab",
          run: () => this.createStack([{ tab: active }, item]),
        };
      }
    }

    if (item.stackId) {
      plan.unstack = {
        label: "Ungroup Tab Stack",
        run: () => this.dissolveStack(item.stackId),
      };
    } else if (containerStack) {
      plan.unstack = {
        label: "Unstack Tab",
        run: () => this.removeFromStack(item),
      };
    }

    let toggleId = item.stackId || containerStack;
    if (toggleId) {
      plan.toggle = {
        label: this.isCollapsed(toggleId)
          ? "Expand Tab Stack"
          : "Collapse Tab Stack",
        run: () => this.toggle(toggleId),
      };
    }
    return plan;
  },

  MENU_ITEMS: {
    context_StackUnderActive: "stack",
    context_StackSelectedTabs: "stackSelected",
    context_Unstack: "unstack",
    context_UnstackSelectedTabs: "unstackSelected",
    context_ToggleStack: "toggle",
  },

  updateMenu() {
    let plan = (this._menuPlan = this._buildMenuPlan());
    let items = [];
    for (let [id, key] of Object.entries(this.MENU_ITEMS)) {
      let menuItem = document.getElementById(id);
      if (!menuItem) {
        continue;
      }
      items.push(menuItem);
      menuItem.hidden = !plan[key];
      if (plan[key]) {
        menuItem.label = plan[key].label;
      }
    }
    let separator = document.getElementById("context_StackSeparator");
    if (separator) {
      separator.hidden = items.every(item => item.hidden);
    }
  },

  doMenuCommand(menuItemId) {
    this._menuPlan?.[this.MENU_ITEMS[menuItemId]]?.run();
  },

  /**
   * Firefox rewrites a tab's label text whenever its page title changes, so
   * a tab shown as a folder has to put the stack name back.
   *
   * @param {MozTabbrowserTab} tab
   */
  _updateFolderLabel(tab) {
    if (tab == this._renamingTab || !tab.stackFolderId) {
      return;
    }
    if (!this.stackExists(tab.stackFolderId)) {
      return;
    }
    let tabLabel = tab.querySelector(".tab-label");
    if (tabLabel) {
      tabLabel.textContent = this.stackName(tab.stackFolderId);
    }
  },

  startRenameStack(stackId, element) {
    if (!this.stackExists(stackId) || !element) {
      return;
    }
    if (this._activeRenameCleanup) {
      this._activeRenameCleanup(true);
    }

    let tabLabel = element.querySelector(".tab-label");
    let container = tabLabel?.parentNode;
    if (!tabLabel || !container) {
      return;
    }

    let input = document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "input"
    );
    input.type = "text";
    input.className = "tab-stack-rename-input";
    input.value = this.stackName(stackId);

    let finished = false;
    let finish = save => {
      if (finished) {
        return;
      }

      finished = true;
      this._renamingTab = null;
      this._renamingElement = null;
      this._activeRenameCleanup = null;
      if (save) {
        this.setStackName(stackId, input.value);
      }
      input.remove();
      tabLabel.hidden = false;
      this.refresh();
    };

    this._renamingTab = element.classList.contains("tab-stack-tab")
      ? null
      : element;
    this._renamingElement = element;
    this._activeRenameCleanup = finish;

    for (let type of ["mousedown", "click", "dblclick"]) {
      input.addEventListener(type, event => event.stopPropagation());
    }
    input.addEventListener("dragstart", event => {
      event.preventDefault();
      event.stopPropagation();
    });

    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        finish(event.key === "Enter");
      }
    });
    input.addEventListener("blur", () => finish(true));

    tabLabel.hidden = true;
    container.insertBefore(input, tabLabel);
    input.focus();
    input.select();
  },

  _addCountBadge(element, count) {
    let closeButton = element.querySelector(".tab-close-button");
    if (closeButton) {
      let badge = document.createElement("span");
      badge.className = "tab-stack-count";
      badge.textContent = count;
      closeButton.before(badge);
    }
  },

  createStackBarTab(item) {
    let folderId = item.stackId || null;
    let tab = folderId ? this.activeTab(folderId) : item.tab;
    let label = folderId ? this.stackName(folderId) : tab.label;
    let isSelected = !folderId && tab.selected;
    let button = document.createXULElement("toolbarbutton");
    button.className = "toolbarbutton-1 tabbrowser-tab tab-stack-tab";
    button.setAttribute("context", "tabContextMenu");
    button.setAttribute("role", "tab");
    button.setAttribute("label", label);
    button.setAttribute("tooltiptext", label);
    button.setAttribute("fadein", "");
    button.setAttribute("aria-selected", isSelected);
    button.toggleAttribute("selected", isSelected);
    button.toggleAttribute(
      "visuallyselected",
      isSelected && tab.hasAttribute("visuallyselected")
    );
    button.tab = tab;
    button.stackId = folderId;
    button.setAttribute("draggable", "true");

    let tabStack = tab.querySelector(".tab-stack").cloneNode(true);
    tabStack.querySelector(".tab-stack-count")?.remove();
    tabStack.querySelector(".tab-stack-rename-input")?.remove();
    if (folderId) {
      tabStack.querySelector(".tab-background")?.removeAttribute("selected");
      tabStack.querySelector(".tab-content")?.removeAttribute("selected");
      this._addCountBadge(tabStack, this.stackTabs(folderId).length);
    }
    let tabLabel = tabStack.querySelector(".tab-label");
    if (tabLabel) {
      tabLabel.hidden = false;
      tabLabel.textContent = label;
    }
    let tabIcon = tabStack.querySelector(".tab-icon-image");
    if (tabIcon) {
      tabIcon.hidden = !!folderId;
    }
    button.append(tabStack);

    button.addEventListener("contextmenu", () => {
      gBrowser.translateTabContextMenu();
    });
    button.addEventListener("mousedown", event => event.stopPropagation());
    button.addEventListener("dblclick", event => {
      event.preventDefault();
      event.stopPropagation();
      if (
        folderId &&
        event.button === 0 &&
        !event.target.closest(".tab-close-button")
      ) {
        this.startRenameStack(folderId, button);
      }
    });

    button.addEventListener("click", event => {
      event.stopPropagation();
      if (event.target.closest(".tab-close-button")) {
        button._closeRequested = true;
        this.closeItems([item]);
      }
    });

    button.addEventListener("command", event => {
      event.stopPropagation();
      if (button._closeRequested || tab.closing) {
        return;
      }
      if (folderId) {
        this.selectStack(folderId);
      } else {
        gBrowser.selectedTab = tab;
      }
    });

    // reordering within the stack bar or dragging from regular tab bar
    button.addEventListener("dragstart", event => {
      event.stopPropagation();
      this._draggedItem = item;
      this._isDraggingTab = true;
      button.toggleAttribute("stack-dragging", true);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/x-tab-stack-drag", "true");
      try {
        event.dataTransfer.mozSetDataAt(this.TAB_DROP_TYPE, tab, 0);
        event.dataTransfer.mozSetDataAt(
          "text/x-moz-text-internal",
          tab.linkedBrowser?.currentURI?.spec || "",
          0
        );
      } catch (e) {}
    });

    let canDrop = draggedItem =>
      draggedItem && !this._sameItem(draggedItem, item);

    button.addEventListener("dragover", event => {
      if (!this.isTabDrag(event)) {
        return;
      }
      let draggedItem = this.getDraggedItem(event);
      if (!canDrop(draggedItem)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      this._isDraggingTab = true;

      let zone = this._dropZone(event, button, !!folderId);
      let row = button.closest(".tab-stack-bar-row");
      if (row) {
        this._clearStackBarIndicators(row);
      }
      button.toggleAttribute("stack-drop-before", zone == "before");
      button.toggleAttribute("stack-drop-after", zone == "after");
      button.toggleAttribute("stack-drop-into", zone == "into");
    });

    button.addEventListener("dragleave", event => {
      event.stopPropagation();
      button.removeAttribute("stack-drop-before");
      button.removeAttribute("stack-drop-after");
      button.removeAttribute("stack-drop-into");
    });

    button.addEventListener("drop", event => {
      let draggedItem = this.getDraggedItem(event);
      if (!canDrop(draggedItem)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      let zone = this._dropZone(event, button, !!folderId);
      button.removeAttribute("stack-drop-before");
      button.removeAttribute("stack-drop-after");
      button.removeAttribute("stack-drop-into");
      this.dropItem(draggedItem, item, zone);
      this._resetDragState();
    });

    // The window-level dragend handler misses this button if a refresh
    // removed it from the document mid-drag.
    button.addEventListener("dragend", event => {
      event.stopPropagation();
      button.removeAttribute("stack-dragging");
      this._onDragEnd();
    });

    return button;
  },

  createStackBarNewTabButton(stackId) {
    let button = document.createXULElement("toolbarbutton");
    button.className = "toolbarbutton-1 tab-stack-newtab-button";
    document.l10n.setAttributes(button, "tabs-toolbar-new-tab");
    button.addEventListener("click", event => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.openTabInStack(stackId);
    });
    return button;
  },

  _setupStackBarRowDnd(row) {
    row.addEventListener("dragover", event => {
      if (event.target.closest(".tab-stack-tab") || !this.isTabDrag(event)) {
        return;
      }
      if (!this.getDraggedItem(event)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      this._isDraggingTab = true;

      this._clearStackBarIndicators(row);
      [...row.querySelectorAll(".tab-stack-tab")]
        .at(-1)
        ?.toggleAttribute("stack-drop-after", true);
    });

    row.addEventListener("dragleave", event => {
      if (
        !event.target.closest(".tab-stack-tab") &&
        !row.contains(event.relatedTarget)
      ) {
        this._clearStackBarIndicators(row);
      }
    });

    row.addEventListener("drop", event => {
      if (event.target.closest(".tab-stack-tab")) {
        return;
      }
      let draggedItem = this.getDraggedItem(event);
      if (!draggedItem) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this._clearStackBarIndicators(row);
      this.addToStack(draggedItem, row.stackId);
      this._resetDragState();
    });
  },

  stackRows() {
    let rows = [];
    let selected = gBrowser.selectedTab;
    if (!selected || selected.pinned) {
      return rows;
    }
    for (let id of this.pathOf(selected)) {
      if (this.isCollapsed(id)) {
        break;
      }
      rows.push(id);
    }
    return rows;
  },

  renderStackBars() {
    let bar = document.getElementById("tab-stack-bars");
    let container = document.getElementById("tab-stack-bars-container");
    if (
      !bar ||
      !container ||
      (this._renamingElement && container.contains(this._renamingElement))
    ) {
      return;
    }

    this._withIndex(() => {
      let stackIds = this._isHorizontal() ? this.stackRows() : [];
      bar.hidden = !stackIds.length;

      let rows = stackIds.map(stackId => {
        let row = document.createXULElement("hbox");
        row.className = "tab-stack-bar-row";
        row.setAttribute("role", "tablist");
        row.stackId = stackId;
        row.append(
          ...this.stackItems(stackId).map(item => this.createStackBarTab(item)),
          this.createStackBarNewTabButton(stackId)
        );
        this._setupStackBarRowDnd(row);
        return row;
      });
      container.replaceChildren(...rows);
    });
  },

  /**
   * @returns {Map<MozTabbrowserTab, string>} The tabs shown as folders in the
   *   tab strip, and the stack each one stands for.
   */
  _folderTabs(isHorizontal) {
    let folders = new Map();
    for (let stack of this._index.stacks.values()) {
      let shown;
      if (isHorizontal) {
        shown = stack.depth == 0;
      } else {
        let path = this._index.paths.get(stack.tabs[0]);
        shown =
          this.isCollapsed(stack.id) &&
          !path.slice(0, stack.depth).some(id => this.isCollapsed(id));
      }
      if (shown) {
        folders.set(this.activeTab(stack.id), stack.id);
      }
    }
    return folders;
  },

  refresh() {
    if (this._mutationDepth) {
      return;
    }
    this._withIndex(() => {
      let isHorizontal = this._isHorizontal();
      let folders = this._folderTabs(isHorizontal);
      for (let tab of this._index.tabs) {
        this._refreshTab(tab, isHorizontal, folders.get(tab));
      }
      this.renderStackBars();
    });
  },

  _refreshTab(tab, isHorizontal, folderId) {
    for (let attribute of [
      "stack-child",
      "stack-hidden",
      "stack-current",
      "stack-collapsed",
      "stack-folder",
    ]) {
      tab.removeAttribute(attribute);
    }
    tab.stackFolderId = folderId || null;
    tab.style.setProperty("--stack-depth", 0);
    tab.querySelector(".tab-stack-count")?.remove();
    let tabLabel = tab.querySelector(".tab-label");
    if (tabLabel && tab != this._renamingTab) {
      tabLabel.textContent = tab.label;
    }
    let tabIcon = tab.querySelector(".tab-icon-image");
    if (tabIcon) {
      tabIcon.hidden = false;
    }

    let path = this._index.paths.get(tab);
    if (!path.length) {
      return;
    }

    if (folderId) {
      tab.toggleAttribute("stack-folder", true);
      this._updateFolderLabel(tab);
      if (tabIcon) {
        tabIcon.hidden = true;
      }
      this._addCountBadge(tab, this.stackTabs(folderId).length);
    }

    // Horizontal tabs show each outer stack as one folder.
    if (isHorizontal) {
      if (!folderId) {
        tab.toggleAttribute("stack-child", true);
      }
      return;
    }

    // Vertical tabs show every tab, indented by how deeply it is nested. A
    // collapsed stack is shown as one folder.
    let collapsedDepth = path.findIndex(id => this.isCollapsed(id));
    let depth = collapsedDepth == -1 ? path.length : collapsedDepth;
    tab.toggleAttribute("stack-child", depth > 0);
    tab.toggleAttribute("stack-hidden", collapsedDepth != -1 && !folderId);
    tab.style.setProperty("--stack-depth", depth);
    if (folderId) {
      tab.toggleAttribute("stack-current", true);
      tab.toggleAttribute("stack-collapsed", true);
    }
  },
};
