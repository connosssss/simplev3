/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

var TabStacks = {
  STACK_KEY: "tab-stack",
  PARENT_KEY: "tab-stack.parent",
  TAB_ID_KEY: "tab-stack.id",
  COLLAPSED_KEY: "tab-stack.collapsed",
  LAST_SELECTED_KEY: "tab-stack.last-selected",
  NAME_KEY: "tab-stack.name",
  TAB_DROP_TYPE: "application/x-moz-tabbrowser-tab",

  get SessionStore() {
    return window.SessionStore;
  },

  init() {
    if (this._initialized) {
      return;
    }
    this._initialized = true;
    this._lastSelectedTabs = new Map();
    this._removeListeners = [];
    this.migrateLegacyStacks();
    this.menu = document.getElementById("tabContextMenu");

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
    // Main tab-bar drags keep a stack together; the stack bar can pull out one tab.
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

  _onTabOpen(event) {
    let forcedParent = this._newTabParent;
    this._newTabParent = null;
    if (forcedParent) {
      this.stack(event.target, forcedParent);
    } else if (event.target.openerTab) {
      this.addToSourceStack(event.target, event.target.openerTab);
    }
    this.refresh();
  },

  _onTabClose(event) {
    this.promoteNextStackTab(event.target);
    this.refresh();
  },

  _onTabSelect(event) {
    let tab = event.target;
    let root = this.isStacked(tab) ? this.topLevelTab(tab) : null;

    if (root && !this._selectingStackRoot) {
      if (tab == root) {
        let lastSelected = this.lastSelectedStackTab(root);
        if (lastSelected && lastSelected != root) {
          gBrowser.selectedTab = lastSelected;
          return;
        }
      }
      this.rememberStackTab(root, tab);
    }
    if (this.isParent(tab)) {
      this.rememberStackTab(tab, tab);
    }

    let child = tab;
    for (let parent = this.parent(child); parent; parent = this.parent(child)) {
      if (parent != root) {
        this.rememberStackTab(parent, child);
      }
      child = parent;
    }
    if (this._isDraggingTab || this._mouseDownOnTab) {
      return;
    }
    this.expandStack(tab);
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

  // Clicking the X on a stack closes every tab in that stack, not just
  // the tab that represents it.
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
    if (!tabsToClose.some(candidate => this.isParent(candidate))) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.closeStacks(tabsToClose);
    // Same double-click protection Firefox applies after a normal close.
    gBrowser.tabContainer._blockDblClick = true;
  },

  _onTabDblClick(event) {
    if (
      event.button !== 0 ||
      event.target.closest(".tab-close-button") ||
      !this._isHorizontal()
    ) {
      return;
    }
    let tab = event.target.closest("tab, .tabbrowser-tab");
    if (!tab || !this.isStacked(tab) || tab !== this.topLevelTab(tab)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.startRenameStack(tab, tab);
  },

  _onDragStart(event) {
    this._mouseDownOnTab = false;
    let tab = event.target?.closest?.("tab, .tabbrowser-tab");
    let stackTab = event.target?.closest?.(".tab-stack-tab");
    if (this._draggedStackTab || tab || stackTab) {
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

  _onTabStripDragOver(event) {
    if (!this.isTabDrag(event)) {
      return;
    }
    let draggedTab = this.getDraggedTab(event);
    let targetTab = event.target.closest("tab, .tabbrowser-tab");
    if (
      !this._draggedStackTab &&
      (!draggedTab ||
        (!this.isStacked(draggedTab) &&
          !(targetTab && this.isStacked(targetTab))))
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    this._updateTabStripDropIndicator(event);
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
    let draggedTab = this.getDraggedTab(event);
    let targetTab =
      event.target.closest("tab, .tabbrowser-tab") ||
      gBrowser.visibleTabs.at(-1);
    if (
      !draggedTab ||
      (!this._draggedStackTab &&
        !this.isStacked(draggedTab) &&
        !(targetTab && this.isStacked(targetTab)))
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this._clearTabStripDropIndicator();

    let dropBefore =
      targetTab &&
      targetTab !== draggedTab &&
      this._isDropBefore(event, targetTab, this._isVertical());

    if (!this._draggedStackTab && this.isStacked(draggedTab)) {
      this.moveStack(draggedTab, targetTab, dropBefore);
    } else {
      this.setStack(draggedTab, "");
      this.SessionStore.deleteCustomTabValue(draggedTab, this.COLLAPSED_KEY);
      // A nested stack leaves its parent together with the tabs inside it.
      let movingTabs = this.subtree(draggedTab);
      if (targetTab && !movingTabs.includes(targetTab)) {
        let targetTabs = this.subtree(targetTab);
        if (dropBefore) {
          gBrowser.moveTabsBefore(movingTabs, targetTabs[0]);
        } else {
          gBrowser.moveTabsAfter(movingTabs, targetTabs.at(-1));
        }
      }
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

  _isDropBefore(event, element, vertical = false) {
    let rect = element.getBoundingClientRect();
    return vertical
      ? event.clientY < rect.top + rect.height / 2
      : event.clientX < rect.left + rect.width / 2;
  },

  _resetDragState() {
    this._draggedStackTab = null;
    this._draggedExternalTab = null;
    this._isDraggingTab = false;
    this._mouseDownOnTab = false;
  },

  _clearStackBarIndicators(scope, includeDragging = false) {
    for (let button of scope.querySelectorAll(".tab-stack-tab")) {
      button.removeAttribute("stack-drop-before");
      button.removeAttribute("stack-drop-after");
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
  },

  _updateTabStripDropIndicator(event) {
    let indicator = gBrowser.tabContainer._tabDropIndicator;
    let arrowScrollbox = gBrowser.tabContainer.arrowScrollbox;
    if (!indicator || !arrowScrollbox) {
      return;
    }

    let isVertical = this._isVertical();
    let rect = arrowScrollbox.getBoundingClientRect();
    let targetTab = event.target.closest("tab, .tabbrowser-tab");
    let edge = 0;
    if (targetTab) {
      let tabRect = targetTab.getBoundingClientRect();
      let dropBefore = this._isDropBefore(event, targetTab, isVertical);
      if (isVertical) {
        edge = (dropBefore ? tabRect.top : tabRect.bottom) - rect.top;
      } else {
        edge = (dropBefore ? tabRect.left : tabRect.right) - rect.left;
      }
    } else {
      let lastTab = gBrowser.visibleTabs.at(-1);
      if (lastTab) {
        let lastRect = lastTab.getBoundingClientRect();
        edge = isVertical
          ? lastRect.bottom - rect.top
          : lastRect.right - rect.left;
      }
    }

    indicator.hidden = false;
    indicator.style.transform = isVertical
      ? `translateY(${Math.round(edge)}px)`
      : `translateX(${Math.round(edge)}px)`;
  },

  isTabDrag(event) {
    if (this._draggedStackTab || this._draggedExternalTab) {
      return true;
    }
    return !!event?.dataTransfer?.types?.includes(this.TAB_DROP_TYPE);
  },

  getDraggedTab(event) {
    if (this._draggedStackTab || this._draggedExternalTab) {
      return this._draggedStackTab || this._draggedExternalTab;
    }
    try {
      return event?.dataTransfer?.mozGetDataAt(this.TAB_DROP_TYPE, 0) || null;
    } catch (e) {
      return null;
    }
  },

  tabs() {
    return [...gBrowser.tabs].filter(tab => !tab.closing);
  },

  /**
   * Runs callback with a lookup table of the stack tree, so that the many
   * parent/child lookups made while rendering don't each scan every tab.
   * The tree must not change while the callback runs.
   */
  _withIndex(callback) {
    if (this._index) {
      return callback();
    }
    let tabs = this.tabs();
    let byId = new Map();
    let order = new Map();
    let childrenOf = new Map();
    tabs.forEach((tab, index) => {
      byId.set(this.tabId(tab), tab);
      order.set(tab, index);
    });
    for (let tab of tabs) {
      let parentId = this.stackId(tab);
      if (parentId) {
        if (!childrenOf.has(parentId)) {
          childrenOf.set(parentId, []);
        }
        childrenOf.get(parentId).push(tab);
      }
    }
    this._index = { tabs, byId, order, childrenOf };
    try {
      return callback();
    } finally {
      this._index = null;
    }
  },

  _sortByTabOrder(tabs) {
    let order =
      this._index?.order ||
      new Map(this.tabs().map((tab, index) => [tab, index]));
    return tabs.sort((a, b) => order.get(a) - order.get(b));
  },

  tabId(tab) {
    let id = this.SessionStore.getCustomTabValue(tab, this.TAB_ID_KEY);
    if (!id) {
      id = Services.uuid.generateUUID().toString();
      this.SessionStore.setCustomTabValue(tab, this.TAB_ID_KEY, id);
    }
    return id;
  },

  stackId(tab) {
    return this.SessionStore.getCustomTabValue(tab, this.PARENT_KEY);
  },

  setStack(tab, parentId) {
    if (parentId) {
      this.SessionStore.setCustomTabValue(tab, this.PARENT_KEY, parentId);
    } else {
      this.SessionStore.deleteCustomTabValue(tab, this.PARENT_KEY);
    }
  },

  parent(tab) {
    let parentId = this.stackId(tab);
    if (!parentId) {
      return null;
    }
    if (this._index) {
      return this._index.byId.get(parentId) || null;
    }
    return (
      this.tabs().find(candidate => this.tabId(candidate) == parentId) || null
    );
  },

  children(tab) {
    let tabId = this.tabId(tab);
    if (this._index) {
      return [...(this._index.childrenOf.get(tabId) || [])];
    }
    return this.tabs().filter(candidate => this.stackId(candidate) == tabId);
  },

  subtree(tab) {
    let tabs = [tab];
    for (let index = 0; index < tabs.length; index++) {
      tabs.push(...this.children(tabs[index]));
    }
    return this._sortByTabOrder(tabs);
  },

  isAncestor(ancestor, tab) {
    for (let parent = this.parent(tab); parent; parent = this.parent(parent)) {
      if (parent == ancestor) {
        return true;
      }
    }
    return false;
  },

  topLevelTab(tab) {
    for (let parent = this.parent(tab); parent; parent = this.parent(tab)) {
      tab = parent;
    }
    return tab;
  },

  migrateLegacyStacks() {
    let stacks = new Map();
    for (let tab of this.tabs()) {
      let stackId = this.SessionStore.getCustomTabValue(tab, this.STACK_KEY);
      if (!stackId) {
        continue;
      }
      if (!stacks.has(stackId)) {
        stacks.set(stackId, []);
      }
      stacks.get(stackId).push(tab);
    }

    for (let stack of stacks.values()) {
      let root = stack.find(tab => tab.selected) || stack[0];
      let collapsed = stack.some(tab => this.isCollapsed(tab));
      for (let tab of stack) {
        this.SessionStore.deleteCustomTabValue(tab, this.STACK_KEY);
        this.SessionStore.deleteCustomTabValue(tab, this.COLLAPSED_KEY);
        if (tab != root) {
          this.setStack(tab, this.tabId(root));
        }
      }
      if (collapsed) {
        this.SessionStore.setCustomTabValue(root, this.COLLAPSED_KEY, "true");
      }
    }
  },

  addToSourceStack(tab, sourceTab) {
    if (
      !this.isStacked(sourceTab) ||
      this.parent(tab) ||
      tab.pinned ||
      tab == sourceTab
    ) {
      return;
    }
    let parent = this.isParent(sourceTab) ? sourceTab : this.parent(sourceTab);
    this.stack(tab, parent);
  },

  openTabInStack(parent) {
    if (!parent || parent.pinned || parent.closing) {
      return;
    }

    this._newTabParent = parent;
    openTrustedLinkIn(BROWSER_NEW_TAB_URL, "tab", {
      relatedToCurrent: true,
      inBackground: false,
      skipTabAnimation: true,
    });
  },

  openTabInActiveStack() {
    let stack = this.activeStackTabs();
    if (stack.length) {
      this.openTabInStack(stack[0]);
    }
  },

  activeStackTabs() {
    let selectedStack = this.stackTabs(gBrowser.selectedTab);
    if (selectedStack.length >= 2 && !this.isCollapsed(selectedStack[0])) {
      return selectedStack;
    }
    return [];
  },

  stackTabs(tab) {
    let root = this.isParent(tab) ? tab : this.parent(tab);
    return root ? [root, ...this.children(root)] : [];
  },

  stackBarTabs(root) {
    return this._sortByTabOrder([root, ...this.children(root)]);
  },

  rememberStackTab(root, tab) {
    this._lastSelectedTabs.set(this.tabId(root), tab);
    this.SessionStore.setCustomTabValue(
      root,
      this.LAST_SELECTED_KEY,
      this.tabId(tab)
    );
  },

  lastSelectedStackTab(root) {
    let allTabs = this.subtree(root);
    let fromMemory = this._lastSelectedTabs.get(this.tabId(root));
    if (fromMemory && !fromMemory.closing && allTabs.includes(fromMemory)) {
      return fromMemory;
    }

    let savedChildId = this.SessionStore.getCustomTabValue(
      root,
      this.LAST_SELECTED_KEY
    );
    if (savedChildId) {
      let savedTab = allTabs.find(
        tab => this.tabId(tab) == savedChildId && !tab.closing
      );
      if (savedTab) {
        this._lastSelectedTabs.set(this.tabId(root), savedTab);
        return savedTab;
      }
    }

    return null;
  },

  activeStackTab(root) {
    if (this.isCollapsed(root)) {
      return root;
    }
    let allTabs = this.subtree(root);
    return (
      allTabs.find(tab => tab.selected) ||
      this.lastSelectedStackTab(root) ||
      root
    );
  },

  currentStackTab(stack) {
    let root = stack[0];
    let active = this.activeStackTab(this.topLevelTab(root));
    if (stack.includes(active)) {
      return active;
    }

    return (
      [...stack]
        .reverse()
        .find(
          tab =>
            tab == gBrowser.selectedTab ||
            this.isAncestor(tab, gBrowser.selectedTab)
        ) || root
    );
  },

  isParent(tab) {
    return !!this.children(tab).length;
  },

  isChild(tab) {
    return !!this.parent(tab);
  },

  isStacked(tab) {
    return this.isParent(tab) || this.isChild(tab);
  },

  stack(tab, parent) {
    if (Array.isArray(tab)) {
      this.stackSelectedTabs(tab);
      return;
    }
    if (
      !tab ||
      !parent ||
      tab == parent ||
      tab.pinned ||
      parent.pinned ||
      this.isAncestor(tab, parent) ||
      this.parent(tab) == parent
    ) {
      return;
    }

    let movingTabs = this.subtree(tab);
    let lastParentTab = this.subtree(parent).at(-1);
    this.setStack(tab, this.tabId(parent));
    gBrowser.moveTabsAfter(movingTabs, lastParentTab);
    this.refresh();
  },

  stackSelectedTabs(tabs) {
    let validTabs = (tabs || []).filter(
      tab => tab && !tab.closing && !tab.pinned
    );
    if (validTabs.length < 2) {
      return;
    }

    let anchor = validTabs.includes(gBrowser.selectedTab)
      ? gBrowser.selectedTab
      : validTabs[0];
    anchor = validTabs.find(
      tab => tab == anchor || this.isAncestor(tab, anchor)
    );
    let roots = validTabs.filter(
      tab =>
        !validTabs.some(
          candidate => candidate != tab && this.isAncestor(candidate, tab)
        )
    );

    for (let tab of roots) {
      if (tab != anchor) {
        this.stack(tab, anchor);
      }
    }

    gBrowser.clearMultiSelectedTabs?.();
    this.refresh();
  },

  unstack(tab) {
    if (Array.isArray(tab)) {
      this.unstackSelectedTabs(tab);
      return;
    }
    if (this._detachFromStack(tab)) {
      this.refresh();
    }
  },

  unstackSelectedTabs(tabs) {
    for (let tab of tabs || []) {
      if (tab && !tab.closing) {
        this._detachFromStack(tab);
      }
    }
    gBrowser.clearMultiSelectedTabs?.();
    this.refresh();
  },

  /**
   * Takes a tab out of its stack without refreshing the tab bar.
   *
   * @returns {boolean} Whether the tab was in a stack.
   */
  _detachFromStack(tab) {
    if (!this.isChild(tab)) {
      return false;
    }
    let root = this.topLevelTab(tab);
    let tabId = this.tabId(tab);
    this.setStack(tab, "");
    this.SessionStore.deleteCustomTabValue(tab, this.COLLAPSED_KEY);
    this.SessionStore.deleteCustomTabValue(tab, this.LAST_SELECTED_KEY);
    if (
      this.SessionStore.getCustomTabValue(root, this.LAST_SELECTED_KEY) == tabId
    ) {
      this.SessionStore.deleteCustomTabValue(root, this.LAST_SELECTED_KEY);
      this._lastSelectedTabs.delete(this.tabId(root));
    }
    return true;
  },

  /**
   * Keeps a stack intact when the tab holding it closes by handing the stack
   * to its next member.
   *
   * @param {MozTabbrowserTab} closingTab
   */
  promoteNextStackTab(closingTab) {
    let [newRoot, ...rest] = this.children(closingTab);
    if (!newRoot) {
      return;
    }

    let oldId = this.tabId(closingTab);
    let newId = this.tabId(newRoot);

    this.setStack(newRoot, this.stackId(closingTab) || "");
    for (let child of rest) {
      this.setStack(child, newId);
    }

    for (let key of [
      this.COLLAPSED_KEY,
      this.NAME_KEY,
      this.LAST_SELECTED_KEY,
    ]) {
      let value = rest.length
        ? this.SessionStore.getCustomTabValue(closingTab, key)
        : "";
      if (key == this.LAST_SELECTED_KEY && value == oldId) {
        value = "";
      }
      if (value) {
        this.SessionStore.setCustomTabValue(newRoot, key, value);
      } else {
        this.SessionStore.deleteCustomTabValue(newRoot, key);
      }
    }

    let remembered = this._lastSelectedTabs.get(oldId);
    this._lastSelectedTabs.delete(oldId);
    if (rest.length && remembered && remembered != closingTab) {
      this._lastSelectedTabs.set(newId, remembered);
    } else {
      this._lastSelectedTabs.delete(newId);
    }

    for (
      let ancestor = this.parent(closingTab);
      ancestor;
      ancestor = this.parent(ancestor)
    ) {
      let ancestorId = this.tabId(ancestor);
      if (
        this.SessionStore.getCustomTabValue(ancestor, this.LAST_SELECTED_KEY) ==
        oldId
      ) {
        this.SessionStore.setCustomTabValue(
          ancestor,
          this.LAST_SELECTED_KEY,
          newId
        );
      }
      if (this._lastSelectedTabs.get(ancestorId) == closingTab) {
        this._lastSelectedTabs.set(ancestorId, newRoot);
      }
    }
  },

  /**
   * Closes the given tabs along with every tab stacked under them.
   *
   * @param {MozTabbrowserTab[]} tabs
   */
  closeStacks(tabs) {
    let tabsToClose = new Set();
    for (let tab of tabs) {
      if (!tab || tab.closing) {
        continue;
      }
      for (let member of this.subtree(tab)) {
        tabsToClose.add(member);
      }
    }
    if (!tabsToClose.size) {
      return;
    }
    gBrowser.removeTabs([...tabsToClose], { animate: true });
  },

  isCollapsed(tab) {
    return (
      this.SessionStore.getCustomTabValue(tab, this.COLLAPSED_KEY) == "true"
    );
  },

  toggle(tab) {
    let stack = this.stackTabs(tab);
    if (stack.length < 2) {
      return;
    }

    let root = stack[0];
    if (this.isCollapsed(root)) {
      this.SessionStore.deleteCustomTabValue(root, this.COLLAPSED_KEY);
    } else {
      if (this.isAncestor(root, gBrowser.selectedTab)) {
        this._selectStackRoot(root);
      }
      this.SessionStore.setCustomTabValue(root, this.COLLAPSED_KEY, "true");
    }
    this.refresh();
  },

  /**
   * Selects a stack's own tab without jumping to its last selected member.
   *
   * @param {MozTabbrowserTab} root
   */
  _selectStackRoot(root) {
    this._selectingStackRoot = true;
    try {
      gBrowser.selectedTab = root;
    } finally {
      this._selectingStackRoot = false;
    }
  },

  expandStack(tab) {
    let root = this.isParent(tab) ? tab : this.parent(tab);
    for (; root; root = this.parent(root)) {
      this.SessionStore.deleteCustomTabValue(root, this.COLLAPSED_KEY);
    }
  },

  /**
   * Move a tab within its stack to a new position relative to a target tab.
   *
   * @param {MozTabbrowserTab} tab - The tab to move.
   * @param {MozTabbrowserTab} targetTab - The tab to position relative to.
   * @param {boolean} before - If true, place before targetTab; otherwise after.
   * @param {MozTabbrowserTab} [root] - The stack both tabs belong to; defaults
   *   to tab's parent.
   */
  moveInStack(tab, targetTab, before = false, root = null) {
    if (!tab || !targetTab || tab === targetTab) {
      return;
    }
    root ||= this.parent(tab);
    if (
      !root ||
      (tab != root && this.parent(tab) != root) ||
      (targetTab != root && this.parent(targetTab) != root)
    ) {
      return;
    }
    let movingTabs = tab == root ? [tab] : this.subtree(tab);
    let targetTabs = targetTab == root ? [targetTab] : this.subtree(targetTab);
    if (before) {
      gBrowser.moveTabsBefore(movingTabs, targetTabs[0]);
    } else {
      gBrowser.moveTabsAfter(movingTabs, targetTabs.at(-1));
    }
    this.refresh();
  },

  moveStack(tab, targetTab, before = false) {
    let movingTabs = this.subtree(this.topLevelTab(tab));
    if (!targetTab || movingTabs.includes(targetTab)) {
      return;
    }
    let targetTabs = this.subtree(this.topLevelTab(targetTab));
    if (before) {
      gBrowser.moveTabsBefore(movingTabs, targetTabs[0]);
    } else {
      gBrowser.moveTabsAfter(movingTabs, targetTabs.at(-1));
    }
  },

  updateMenu() {
    let tab = TabContextMenu.contextTab;
    let parent = gBrowser.selectedTab;
    let isMulti = !!TabContextMenu.multiselected;
    let contextTabs = [tab];
    if (isMulti && TabContextMenu.contextTabs) {
      contextTabs = TabContextMenu.contextTabs;
    }
    let unpinnedSelectedTabs = contextTabs.filter(
      t => t && !t.pinned && !t.closing
    );

    let stackRoots = unpinnedSelectedTabs.filter(
      t =>
        !unpinnedSelectedTabs.some(
          candidate => candidate != t && this.isAncestor(candidate, t)
        )
    );
    let canStackMulti = isMulti && stackRoots.length >= 2;

    let canCreateNested =
      !isMulti && tab && tab == parent && !tab.pinned && this.isChild(tab);
    let canStackSingle =
      canCreateNested ||
      (!isMulti &&
        tab &&
        parent &&
        tab != parent &&
        !tab.pinned &&
        !parent.pinned &&
        !this.isAncestor(tab, parent) &&
        this.parent(tab) != parent);

    let canUnstackMulti =
      isMulti && unpinnedSelectedTabs.some(t => this.isChild(t));
    let canUnstackSingle = !isMulti && tab && this.isChild(tab);

    let stack = document.getElementById("context_StackUnderActive");
    let stackSelected = document.getElementById("context_StackSelectedTabs");
    let unstack = document.getElementById("context_Unstack");
    let unstackSelected = document.getElementById(
      "context_UnstackSelectedTabs"
    );
    let toggle = document.getElementById("context_ToggleStack");
    let separator = document.getElementById("context_StackSeparator");

    if (stackSelected) {
      stackSelected.hidden = !canStackMulti;
      if (stack) {
        stack.hidden = !canStackSingle;
        stack.label = canCreateNested
          ? "Create Nested Tab Stack"
          : "Stack Under Active Tab";
      }
    } else if (stack) {
      stack.hidden = !canStackSingle && !canStackMulti;
      if (canCreateNested) {
        stack.label = "Create Nested Tab Stack";
      } else if (canStackMulti) {
        stack.label = "Stack Selected Tabs";
      } else {
        stack.label = "Stack Under Active Tab";
      }
    }

    if (unstackSelected) {
      unstackSelected.hidden = !canUnstackMulti;
      if (unstack) {
        unstack.hidden = !canUnstackSingle;
      }
    } else if (unstack) {
      unstack.hidden = !canUnstackSingle && !canUnstackMulti;
      unstack.label = canUnstackMulti ? "Unstack Selected Tabs" : "Unstack Tab";
    }

    if (toggle) {
      toggle.hidden = isMulti || !this.isParent(tab);
      toggle.label = this.isCollapsed(tab)
        ? "Expand Tab Stack"
        : "Collapse Tab Stack";
    }

    if (separator) {
      separator.hidden = [
        stack,
        stackSelected,
        unstack,
        unstackSelected,
        toggle,
      ].every(item => !item || item.hidden);
    }
  },

  stackName(tab) {
    let customName = this.SessionStore.getCustomTabValue(tab, this.NAME_KEY);
    if (customName?.trim()) {
      return customName.trim();
    }
    let stackFolders = (this._index?.tabs || this.tabs()).filter(candidate =>
      this.isParent(candidate)
    );
    return `Stack ${stackFolders.indexOf(tab) + 1}`;
  },

  setCustomStackName(tab, name) {
    if (!tab || tab.closing) {
      return;
    }
    let trimmed = (name || "").trim();
    if (trimmed) {
      this.SessionStore.setCustomTabValue(tab, this.NAME_KEY, trimmed);
    } else {
      this.SessionStore.deleteCustomTabValue(tab, this.NAME_KEY);
    }
  },

  /**
   * Firefox rewrites a tab's label text whenever its page title changes, so
   * a stack's own tab has to put the stack name back.
   *
   * @param {MozTabbrowserTab} tab
   */
  _updateFolderLabel(tab) {
    if (
      !this._isHorizontal() ||
      tab == this._renamingTab ||
      this.isChild(tab) ||
      !this.isParent(tab)
    ) {
      return;
    }
    let tabLabel = tab.querySelector(".tab-label");
    if (tabLabel) {
      tabLabel.textContent = this.stackName(tab);
    }
  },

  startRenameStack(tab, element) {
    if (!tab || tab.closing || !element) {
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
    input.value = this.stackName(tab);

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
        this.setCustomStackName(tab, input.value);
      }
      input.remove();
      tabLabel.hidden = false;
      this.refresh();
    };

    this._renamingTab = tab;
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

  createStackBarTab(tab, selected = tab.selected, folderName = null) {
    let label = folderName || tab.label;
    let isSelected = selected && !folderName;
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
    button.setAttribute("draggable", "true");

    let tabStack = tab.querySelector(".tab-stack").cloneNode(true);
    tabStack.querySelector(".tab-stack-count")?.remove();
    if (folderName) {
      tabStack.querySelector(".tab-background")?.removeAttribute("selected");
      tabStack.querySelector(".tab-content")?.removeAttribute("selected");
      this._addCountBadge(tabStack, this.subtree(tab).length);
    }
    let tabLabel = tabStack.querySelector(".tab-label");
    if (tabLabel) {
      tabLabel.textContent = label;
    }
    let tabIcon = tabStack.querySelector(".tab-icon-image");
    if (tabIcon) {
      tabIcon.hidden = !!folderName;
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
        folderName &&
        event.button === 0 &&
        !event.target.closest(".tab-close-button")
      ) {
        this.startRenameStack(tab, button);
      }
    });

    button.addEventListener("click", event => {
      event.stopPropagation();
      if (event.target.closest(".tab-close-button")) {
        button._closeRequested = true;
        // A nested stack shown as a folder closes with all its tabs.
        if (folderName) {
          this.closeStacks([tab]);
        } else {
          gBrowser.removeTab(tab);
        }
      }
    });

    button.addEventListener("command", event => {
      event.stopPropagation();
      if (button._closeRequested || tab.closing) {
        return;
      }
      if (tab == this.topLevelTab(tab)) {
        this._selectStackRoot(tab);
      } else {
        gBrowser.selectedTab = tab;
      }
    });

    // reordering within the stack bar or dragging from regular tab bar
    button.addEventListener("dragstart", event => {
      event.stopPropagation();
      this._draggedStackTab = tab;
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

    button.addEventListener("dragover", event => {
      if (!this.isTabDrag(event)) {
        return;
      }
      let draggedTab = this.getDraggedTab(event);
      if (
        draggedTab &&
        (draggedTab === tab || draggedTab.pinned || draggedTab.closing)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      this._isDraggingTab = true;

      let dropBefore = this._isDropBefore(event, button);
      let row = button.closest(".tab-stack-bar-row");
      if (row) {
        this._clearStackBarIndicators(row);
      }
      button.toggleAttribute("stack-drop-before", dropBefore);
      button.toggleAttribute("stack-drop-after", !dropBefore);
    });

    button.addEventListener("dragleave", event => {
      event.stopPropagation();
      button.removeAttribute("stack-drop-before");
      button.removeAttribute("stack-drop-after");
    });

    button.addEventListener("drop", event => {
      let draggedTab = this.getDraggedTab(event);
      if (
        !draggedTab ||
        draggedTab === tab ||
        draggedTab.pinned ||
        draggedTab.closing
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      let dropBefore = this._isDropBefore(event, button);
      button.removeAttribute("stack-drop-before");
      button.removeAttribute("stack-drop-after");

      let root = button.closest(".tab-stack-bar-row")?.stackRoot;
      if (!root) {
        return;
      }

      let inRow = candidate =>
        candidate == root || this.parent(candidate) == root;
      if (!inRow(draggedTab)) {
        this.stack(draggedTab, root);
      }
      if (inRow(draggedTab) && inRow(tab)) {
        this.moveInStack(draggedTab, tab, dropBefore, root);
      }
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

  createStackBarNewTabButton(stackRoot = null) {
    let button = document.createXULElement("toolbarbutton");
    button.className = "toolbarbutton-1 tab-stack-newtab-button";
    document.l10n.setAttributes(button, "tabs-toolbar-new-tab");
    button.addEventListener("click", event => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      let root =
        stackRoot ||
        button.closest(".tab-stack-bar-row")?.stackRoot ||
        this.activeStackTabs()[0];
      if (root) {
        this.openTabInStack(root);
      }
    });
    return button;
  },

  _setupStackBarRowDnd(row) {
    row.addEventListener("dragover", event => {
      if (event.target.closest(".tab-stack-tab") || !this.isTabDrag(event)) {
        return;
      }
      let draggedTab = this.getDraggedTab(event);
      if (draggedTab && (draggedTab.pinned || draggedTab.closing)) {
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
      let draggedTab = this.getDraggedTab(event);
      if (!draggedTab || draggedTab.pinned || draggedTab.closing) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this._clearStackBarIndicators(row);

      let root = row.stackRoot;
      if (!root) {
        return;
      }

      if (draggedTab == root || this.parent(draggedTab) == root) {
        let lastTab = this.children(root).at(-1);
        if (lastTab && draggedTab !== lastTab) {
          this.moveInStack(draggedTab, lastTab, false, root);
        }
      } else {
        this.stack(draggedTab, root);
      }
      this._resetDragState();
    });
  },

  stackRows() {
    let rows = [];
    let tab = gBrowser.selectedTab;
    while (tab) {
      let stack = this.stackTabs(tab);
      if (!stack.length) {
        break;
      }
      if (!this.isCollapsed(stack[0])) {
        rows.unshift(stack);
      }
      tab = this.parent(stack[0]);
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
      let stacks = this._isHorizontal() ? this.stackRows() : [];
      bar.hidden = !stacks.length;

      let rows = stacks.map(stack => {
        let root = stack[0];
        let row = document.createXULElement("hbox");
        row.className = "tab-stack-bar-row";
        row.setAttribute("role", "tablist");
        row.stackRoot = root;
        let currentTab = this.currentStackTab(stack);
        row.append(
          ...this.stackBarTabs(root).map(tab =>
            this.createStackBarTab(
              tab,
              tab == currentTab,
              tab != root && this.isParent(tab) ? this.stackName(tab) : null
            )
          ),
          this.createStackBarNewTabButton(root)
        );
        this._setupStackBarRowDnd(row);
        return row;
      });
      container.replaceChildren(...rows);
    });
  },

  refresh() {
    this._withIndex(() => {
      let isHorizontal = this._isHorizontal();
      for (let tab of this._index.tabs) {
        this._refreshTab(tab, isHorizontal);
      }
      this.renderStackBars();
    });
  },

  _refreshTab(tab, isHorizontal) {
    for (let attribute of [
      "stack-child",
      "stack-hidden",
      "stack-current",
      "stack-collapsed",
      "stack-folder",
    ]) {
      tab.removeAttribute(attribute);
    }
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

    // Horizontal tabs show a whole stack as one folder tab.
    if (isHorizontal && this.isStacked(tab)) {
      if (this.isChild(tab)) {
        tab.toggleAttribute("stack-child", true);
        return;
      }
      tab.toggleAttribute("stack-folder", true);
      this._updateFolderLabel(tab);
      if (tabIcon) {
        tabIcon.hidden = true;
      }
      this._addCountBadge(tab, this.subtree(tab).length);
      return;
    }

    // Vertical tabs show every tab, indented by how deeply it is nested.
    let depth = 0;
    let hidden = false;
    for (let parent = this.parent(tab); parent; parent = this.parent(parent)) {
      depth++;
      hidden ||= this.isCollapsed(parent);
    }
    tab.toggleAttribute("stack-child", depth > 0);
    tab.toggleAttribute("stack-hidden", hidden);
    tab.style.setProperty("--stack-depth", depth);

    if (this.isParent(tab)) {
      tab.toggleAttribute("stack-current", true);
      tab.toggleAttribute("stack-collapsed", this.isCollapsed(tab));
      this._addCountBadge(tab, this.subtree(tab).length);
    }
  },
};
