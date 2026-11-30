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

  get SessionStore() {
    if (this._SessionStore) {
      return this._SessionStore;
    }
    if (typeof SessionStore !== "undefined") {
      this._SessionStore = SessionStore;
      return this._SessionStore;
    }
    if (window.SessionStore) {
      this._SessionStore = window.SessionStore;
      return this._SessionStore;
    }
    try {
      this._SessionStore = ChromeUtils.importESModule(
        "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs"
      ).SessionStore;
      return this._SessionStore;
    } catch (e) {
      return window.SessionStore;
    }
  },

  init() {
    if (this._initialized) {
      return;
    }
    this._initialized = true;
    this._lastSelectedTabs = new Map();
    this.migrateLegacyStacks();

    this._onTabOpen = event => {
      let forcedParent = this._newTabParent;
      this._newTabParent = null;
      if (forcedParent) {
        this.stack(event.target, forcedParent);
      } else if (event.target.openerTab) {
        this.addToSourceStack(event.target, event.target.openerTab);
      }
      this.refresh();
    };
    this._onTabClose = event => {
      this.promoteNextStackTab(event.target);
      this.refresh();
    };
    this._onTabSelect = event => {
      let root = this.isStacked(event.target)
        ? this.topLevelTab(event.target)
        : null;

      if (root && event.target === root && !this._selectingStackRoot) {
        let lastSelected = this.lastSelectedStackTab(root);
        if (lastSelected && lastSelected !== root && !lastSelected.closing) {
          gBrowser.selectedTab = lastSelected;
          return;
        }
      }

      if (root && !this._selectingStackRoot) {
        this.rememberStackTab(root, event.target);
      }
      if (this.isParent(event.target)) {
        this.rememberStackTab(event.target, event.target);
      }

      let child = event.target;
      let parent = this.parent(child);
      while (parent) {
        if (parent != root) {
          this.rememberStackTab(parent, child);
        }
        child = parent;
        parent = this.parent(child);
      }
      if (this._isDraggingTab || this._mouseDownOnTab) {
        return;
      }
      this.expandStack(event.target);
      this.refresh();
    };
    this._onTabAttrModified = () => {
      if (this._isDraggingTab || this._mouseDownOnTab) {
        return;
      }
      this.renderStackBars();
    };
    // Main tab-bar drags keep a stack together; the stack bar can pull out one tab.
    this._onTabMove = () => this.refresh();
    this._onPopupShowing = event => {
      if (event.target == this.menu) {
        this.updateMenu();
      }
    };

    this._onTabMouseDown = event => {

      if (event.button !== 0) {
        return;
      }

      let tab = event.target.closest("tab, .tabbrowser-tab");
      if (tab) {
        this._mouseDownOnTab = true;
      }
    };

    this._onTabMouseUp = () => {
      if (this._mouseDownOnTab) {
        this._mouseDownOnTab = false;
        this.expandStack(gBrowser.selectedTab);
        this.refresh();
      }
    };

    this._onTabDblClick = event => {
      if (event.button !== 0 || event.target.closest(".tab-close-button")) {
        return;
      }
      if (gBrowser.tabContainer.getAttribute("orient") != "horizontal") {
        return;
      }
      let tab = event.target.closest("tab, .tabbrowser-tab");
      if (!tab || !this.isStacked(tab) || tab !== this.topLevelTab(tab)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.startRenameStack(tab, tab);
    };

    this._onDragStart = event => {
      this._mouseDownOnTab = false;
      let target = event.target;
      let tab = target?.closest?.("tab, .tabbrowser-tab");
      let stackTab = target?.closest?.(".tab-stack-tab");

      if (this._draggedStackTab || tab || stackTab) {
        this._isDraggingTab = true;
      }

      if (tab && !stackTab) {
        this._draggedExternalTab = tab;
      }
    };

    this._onDragEnd = () => {
      this._isDraggingTab = false;
      this._mouseDownOnTab = false;
      this._draggedStackTab = null;
      this._draggedExternalTab = null;
      this._draggedButton = null;
      this._clearTabStripDropIndicator();

      let row = document.querySelector(".tab-stack-bar-row");
      if (row) {
        for (let child of row.children) {
          child.removeAttribute("stack-drop-before");
          child.removeAttribute("stack-drop-after");
          child.removeAttribute("stack-dragging");
        }
      }

      this.refresh();
    };

    this._onTabStripDragOver = event => {
      if (!this.isTabDrag(event)) {
        return;
      }

      let draggedTab = this.getDraggedTab(event);
      let targetTab = event.target.closest("tab, .tabbrowser-tab");
      if (draggedTab) {
        if (
          !this._draggedStackTab &&
          !this.isStacked(draggedTab) &&
          !(targetTab && this.isStacked(targetTab))
        ) {
          return;
        }
      } 
      else if (!this._draggedStackTab) {
        return;
      }


      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      this._updateTabStripDropIndicator(event);
    };

    this._onTabStripDragLeave = event => {
      if (event.relatedTarget && !gBrowser.tabContainer.contains(event.relatedTarget)) {
        this._clearTabStripDropIndicator();
      }
    };

    this._onTabStripDrop = event => {
      if (!this.isTabDrag(event)) {
        return;
      }

      let draggedTab = this.getDraggedTab(event);
      let targetTab = event.target.closest("tab, .tabbrowser-tab");
      if (!targetTab) {
        targetTab = gBrowser.visibleTabs.at(-1);
      }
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

      let isVertical = gBrowser.tabContainer.getAttribute("orient") == "vertical";
      let dropBefore = false;

      if (targetTab && targetTab !== draggedTab) {
        let tabRect = targetTab.getBoundingClientRect();
        dropBefore = isVertical
          ? event.clientY < tabRect.top + tabRect.height / 2
          : event.clientX < tabRect.left + tabRect.width / 2;
      }

      if (!this._draggedStackTab && this.isStacked(draggedTab)) {
        this.moveStack(draggedTab, targetTab, dropBefore);
      } else {
        this.setStack(draggedTab, "");
        this.SessionStore.deleteCustomTabValue(draggedTab, this.COLLAPSED_KEY);

        if (targetTab && targetTab !== draggedTab) {
          let targetTabs = this.subtree(targetTab);
          targetTab = targetTabs.length
            ? targetTabs[dropBefore ? 0 : targetTabs.length - 1]
            : targetTab;
          if (dropBefore) {
            gBrowser.moveTabBefore(draggedTab, targetTab);
          }
          else {
            gBrowser.moveTabAfter(draggedTab, targetTab);
          }
        }
      }

      this._draggedStackTab = null;
      this._draggedExternalTab = null;
      this._draggedButton = null;
      this._isDraggingTab = false;
      this._mouseDownOnTab = false;
      this.refresh();
    };
    gBrowser.tabContainer.addEventListener("TabOpen", this._onTabOpen);
    gBrowser.tabContainer.addEventListener("TabClose", this._onTabClose);
    gBrowser.tabContainer.addEventListener("TabSelect", this._onTabSelect);
    gBrowser.tabContainer.addEventListener("TabMove", this._onTabMove);
    gBrowser.tabContainer.addEventListener(
      "TabAttrModified",
      this._onTabAttrModified
    );
    gBrowser.tabContainer.addEventListener(
      "mousedown",
      this._onTabMouseDown,
      true
    );
    gBrowser.tabContainer.addEventListener(
      "dblclick",
      this._onTabDblClick,
      true
    );
    gBrowser.tabContainer.addEventListener(
      "dragover",
      this._onTabStripDragOver,
      true
    );
    gBrowser.tabContainer.addEventListener(
      "dragleave",
      this._onTabStripDragLeave,
      true
    );
    gBrowser.tabContainer.addEventListener(
      "drop",
      this._onTabStripDrop,
      true
    );
    window.addEventListener("mouseup", this._onTabMouseUp, true);
    window.addEventListener("dragstart", this._onDragStart, true);
    window.addEventListener("dragend", this._onDragEnd, true);
    this.menu = document.getElementById("tabContextMenu");
    this.menu.addEventListener("popupshowing", this._onPopupShowing);
    this.refresh();
  },

  uninit() {
    if (!this._initialized) {
      return;
    }
    gBrowser.tabContainer.removeEventListener("TabOpen", this._onTabOpen);
    gBrowser.tabContainer.removeEventListener("TabClose", this._onTabClose);
    gBrowser.tabContainer.removeEventListener("TabSelect", this._onTabSelect);
    gBrowser.tabContainer.removeEventListener("TabMove", this._onTabMove);
    gBrowser.tabContainer.removeEventListener(
      "TabAttrModified",
      this._onTabAttrModified
    );
    gBrowser.tabContainer.removeEventListener(
      "mousedown",
      this._onTabMouseDown,
      true
    );
    gBrowser.tabContainer.removeEventListener(
      "dblclick",
      this._onTabDblClick,
      true
    );
    gBrowser.tabContainer.removeEventListener(
      "dragover",
      this._onTabStripDragOver,
      true
    );
    gBrowser.tabContainer.removeEventListener(
      "dragleave",
      this._onTabStripDragLeave,
      true
    );
    gBrowser.tabContainer.removeEventListener(
      "drop",
      this._onTabStripDrop,
      true
    );
    window.removeEventListener("mouseup", this._onTabMouseUp, true);
    window.removeEventListener("dragstart", this._onDragStart, true);
    window.removeEventListener("dragend", this._onDragEnd, true);
    this.menu.removeEventListener("popupshowing", this._onPopupShowing);
    this._initialized = false;
  },

  _clearTabStripDropIndicator() {
    let ind = gBrowser.tabContainer._tabDropIndicator;
    if (ind) {
      ind.hidden = true;
    }
  },

  _updateTabStripDropIndicator(event) {
    let ind = gBrowser.tabContainer._tabDropIndicator;

    if (!ind) {
      return;
    }

    let arrowScrollbox = gBrowser.tabContainer.arrowScrollbox;

    if (!arrowScrollbox) {
      return;
    }

    let isVertical = gBrowser.tabContainer.getAttribute("orient") == "vertical";
    let rect = arrowScrollbox.getBoundingClientRect();
    let targetTab = event.target.closest("tab, .tabbrowser-tab");
    let newMargin = 0;

    if (targetTab) {
      let tabRect = targetTab.getBoundingClientRect();

      if (isVertical) {
        let dropBefore = event.clientY < tabRect.top + tabRect.height / 2;
        newMargin = (dropBefore ? tabRect.top : tabRect.bottom) - rect.top;
      } 
      else {
        let dropBefore = event.clientX < tabRect.left + tabRect.width / 2;
        newMargin = (dropBefore ? tabRect.left : tabRect.right) - rect.left;
      }

    } 
    
    else {
      let lastTab = gBrowser.visibleTabs.at(-1);
      if (lastTab) {
        let lastRect = lastTab.getBoundingClientRect();
        newMargin = isVertical
          ? lastRect.bottom - rect.top
          : lastRect.right - rect.left;
      }
    }

    ind.hidden = false;
    ind.style.transform = isVertical ? "translateY(" + Math.round(newMargin) + "px)" : "translateX(" + Math.round(newMargin) + "px)";
  },

  activeStackTabs() {
    let selectedStack = this.stackTabs(gBrowser.selectedTab);
    if (selectedStack.length >= 2 && !this.isCollapsed(selectedStack[0])) {
      return selectedStack;
    }
    return [];
  },

  isTabDrag(event) {
    if (this._draggedStackTab || this._draggedExternalTab) {
      return true;
    }

    let dt = event?.dataTransfer;
    if (!dt) {
      return false;
    }

    const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
    if (dt.types) {

      if (
        typeof dt.types.includes === "function" &&
        dt.types.includes(TAB_DROP_TYPE)
      ) {
        return true;
      }

      if (
        typeof dt.types.contains === "function" &&
        dt.types.contains(TAB_DROP_TYPE)
      ) {
        return true;
      }

    }


    try {
      if (dt.mozItemCount > 0) {
        let types = dt.mozTypesAt(0);
        if (
          types &&
          (types.contains?.(TAB_DROP_TYPE) || types.includes?.(TAB_DROP_TYPE))
        ) {
          return true;
        }
      }
    } 
    catch (e) {}
    return false;
  },

  getDraggedTab(event) {
    if (this._draggedStackTab) {
      return this._draggedStackTab;
    }

    if (this._draggedExternalTab) {
      return this._draggedExternalTab;
    }

    let dt = event?.dataTransfer;
    if (!dt) {
      return null;
    }

    const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
    try {
      let tab = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
      if (tab) {
        return tab;
      }
    } 
    catch (e) {}

    try {
      if (dt.mozItemCount > 0) {
        let tab = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
        if (tab) {
          return tab;
        }
      }
    } 
    catch (e) {}
    return null;
  },

  tabs() {
    return [...gBrowser.tabs].filter(tab => !tab.closing);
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
    let parent = this.tabs().find(candidate => this.tabId(candidate) == parentId);
    return parent || null;
  },

  children(tab) {
    let tabId = this.tabId(tab);
    return this.tabs().filter(candidate => this.stackId(candidate) == tabId);
  },

  subtree(tab) {
    let tabs = [tab];
    for (let index = 0; index < tabs.length; index++) {
      tabs.push(...this.children(tabs[index]));
    }
    let tabOrder = new Map(this.tabs().map((candidate, index) => [candidate, index]));
    return tabs.sort((a, b) => tabOrder.get(a) - tabOrder.get(b));
  },

  isAncestor(ancestor, tab) {
    let parent = this.parent(tab);
    while (parent) {
      if (parent == ancestor) {
        return true;
      }
      parent = this.parent(parent);
    }
    return false;
  },

  topLevelTab(tab) {
    let parent = this.parent(tab);
    while (parent) {
      tab = parent;
      parent = this.parent(tab);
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
    let parent = this.children(sourceTab).length
      ? sourceTab
      : this.parent(sourceTab);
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

  stackTabs(tab) {
    let root = this.children(tab).length ? tab : this.parent(tab);
    return root ? [root, ...this.children(root)] : [];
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

  stackBarTabs(root) {
    let tabOrder = new Map(
      this.tabs().map((tab, index) => [tab, index])
    );
    return [root, ...this.children(root)].sort(
      (a, b) => tabOrder.get(a) - tabOrder.get(b)
    );
  },

  activeStackTab(root) {
    if (this.isCollapsed(root)) {
      return root;
    }

    let allTabs = this.subtree(root);
    let selected = allTabs.find(t => t.selected);
    if (selected) {
      return selected;
    }

    return this.lastSelectedStackTab(root) || root;
  },

  currentStackTab(stack) {
    let root = stack[0];
    let topRoot = this.topLevelTab(root);
    let active = this.activeStackTab(topRoot);
    if (stack.includes(active)) {
      return active;
    }

    return (
      [...stack]
        .reverse()
        .find(
          tab =>
            tab == gBrowser.selectedTab || this.isAncestor(tab, gBrowser.selectedTab)
        ) ||
      root
    );
  },

  isParent(tab) {
    return this.children(tab).length > 0;
  },

  isChild(tab) {
    return !!this.parent(tab);
  },

  isStacked(tab) {
    return this.isParent(tab) || this.isChild(tab);
  },

  stack(tab, parent) {
    if (Array.isArray(tab)) {
      return this.stackSelectedTabs(tab);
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
    anchor = validTabs.find(tab => tab == anchor || this.isAncestor(tab, anchor));
    let roots = validTabs.filter(
      tab => !validTabs.some(candidate => candidate != tab && this.isAncestor(candidate, tab))
    );

    for (let tab of roots) {
      if (tab != anchor) {
        this.stack(tab, anchor);
      }
    }

    if (gBrowser.clearMultiSelectedTabs) {
      gBrowser.clearMultiSelectedTabs();
    }
    this.refresh();
  },

  unstack(tab) {
    if (Array.isArray(tab)) {
      return this.unstackSelectedTabs(tab);
    }
    if (!this.isChild(tab)) {
      return;
    }
    let root = this.topLevelTab(tab);
    this.setStack(tab, "");
    this.SessionStore.deleteCustomTabValue(tab, this.COLLAPSED_KEY);
    this.SessionStore.deleteCustomTabValue(tab, this.LAST_SELECTED_KEY);
    if (root) {
      let savedId = this.SessionStore.getCustomTabValue(
        root,
        this.LAST_SELECTED_KEY
      );
      if (savedId == this.tabId(tab)) {
        this.SessionStore.deleteCustomTabValue(
          root,
          this.LAST_SELECTED_KEY
        );
        this._lastSelectedTabs.delete(this.tabId(root));
      }
    }
    this.refresh();
  },

  unstackSelectedTabs(tabs) {
    let validTabs = (tabs || []).filter(tab => tab && !tab.closing);
    for (let tab of validTabs) {
      if (this.isChild(tab)) {
        let root = this.topLevelTab(tab);
        this.setStack(tab, "");
        this.SessionStore.deleteCustomTabValue(tab, this.COLLAPSED_KEY);
        this.SessionStore.deleteCustomTabValue(tab, this.LAST_SELECTED_KEY);
        if (root) {
          let savedId = this.SessionStore.getCustomTabValue(
            root,
            this.LAST_SELECTED_KEY
          );
          if (savedId == this.tabId(tab)) {
            this.SessionStore.deleteCustomTabValue(
              root,
              this.LAST_SELECTED_KEY
            );
            this._lastSelectedTabs.delete(this.tabId(root));
          }
        }
      }
    }
    if (gBrowser.clearMultiSelectedTabs) {
      gBrowser.clearMultiSelectedTabs();
    }
    this.refresh();
  },

  /**
   * Keeps a stack intact when the tab holding it closes by handing the stack
   * to its next member.
   * @param {MozTabbrowserTab} closingTab
   */
  promoteNextStackTab(closingTab) {
    let children = this.children(closingTab);
    if (!children.length) {
      return;
    }

    let tabOrder = new Map(this.tabs().map((tab, index) => [tab, index]));
    children.sort((a, b) => tabOrder.get(a) - tabOrder.get(b));
    let [newRoot, ...rest] = children;
    let oldId = this.tabId(closingTab);
    let newId = this.tabId(newRoot);

    this.setStack(newRoot, this.stackId(closingTab) || "");
    for (let child of rest) {
      this.setStack(child, newId);
    }

    for (let key of [this.COLLAPSED_KEY, this.NAME_KEY, this.LAST_SELECTED_KEY]) {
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
    } 
    
    else {
      this._lastSelectedTabs.delete(newId);
    }

    let ancestor = this.parent(closingTab);

    while (ancestor) {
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
      ancestor = this.parent(ancestor);
    }
  },

  isCollapsed(tab) {
    return this.SessionStore.getCustomTabValue(tab, this.COLLAPSED_KEY) == "true";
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
        this._selectingStackRoot = true;
        try {
          gBrowser.selectedTab = root;
        } finally {
          this._selectingStackRoot = false;
        }
      }
      this.SessionStore.setCustomTabValue(root, this.COLLAPSED_KEY, "true");
    }
    this.refresh();
  },

  expandStack(tab) {
    let root = this.children(tab).length ? tab : this.parent(tab);
    while (root) {
      this.SessionStore.deleteCustomTabValue(root, this.COLLAPSED_KEY);
      root = this.parent(root);
    }
  },

  /**
   * Move a tab within its stack to a new position relative to a target tab.
   * @param {MozTabbrowserTab} tab - The tab to move.
   * @param {MozTabbrowserTab} targetTab - The tab to position relative to.
   * @param {boolean} before - If true, place before targetTab; otherwise after.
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
    let root = this.topLevelTab(tab);
    let movingTabs = this.subtree(root);
    if (!targetTab || movingTabs.includes(targetTab)) {
      return;
    }
    let targetRoot = this.topLevelTab(targetTab);
    let targetTabs = this.subtree(targetRoot);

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
    let contextTabs =
      isMulti && TabContextMenu.contextTabs
        ? TabContextMenu.contextTabs
        : tab
        ? [tab]
        : [];
    let unpinnedSelectedTabs = contextTabs.filter(
      t => t && !t.pinned && !t.closing
    );

    let stackRoots = unpinnedSelectedTabs.filter(
      tab =>
        !unpinnedSelectedTabs.some(
          candidate => candidate != tab && this.isAncestor(candidate, tab)
        )
    );
    let canStackMulti = isMulti && stackRoots.length >= 2;

    let canCreateNested =
      !isMulti &&
      tab &&
      tab == parent &&
      !tab.pinned &&
      this.isChild(tab);
    let canStackSingle =
      canCreateNested ||
      !isMulti &&
      tab &&
      parent &&
      tab != parent &&
      !tab.pinned &&
      !parent.pinned &&
      !this.isAncestor(tab, parent) &&
      this.parent(tab) != parent;

    let canUnstackMulti =
      isMulti &&
      unpinnedSelectedTabs.some(t => this.isChild(t));
    let canUnstackSingle = !isMulti && tab && this.isChild(tab);

    let stack = document.getElementById("context_StackUnderActive");
    let stackSelected = document.getElementById("context_StackSelectedTabs");
    let unstack = document.getElementById("context_Unstack");
    let unstackSelected = document.getElementById("context_UnstackSelectedTabs");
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
      stack.label = canCreateNested
        ? "Create Nested Tab Stack"
        : canStackMulti
        ? "Stack Selected Tabs"
        : "Stack Under Active Tab";
    }

    if (unstackSelected) {
      unstackSelected.hidden = !canUnstackMulti;
      if (unstack) {
        unstack.hidden = !canUnstackSingle;
      }
    } else if (unstack) {
      unstack.hidden = !canUnstackSingle && !canUnstackMulti;
      unstack.label = canUnstackMulti
        ? "Unstack Selected Tabs"
        : "Unstack Tab";
    }

    if (toggle) {
      toggle.hidden = isMulti || !this.isParent(tab);
      toggle.label = this.isCollapsed(tab)
        ? "Expand Tab Stack"
        : "Collapse Tab Stack";
    }

    if (separator) {
      separator.hidden =
        (!stack || stack.hidden) &&
        (!stackSelected || stackSelected.hidden) &&
        (!unstack || unstack.hidden) &&
        (!unstackSelected || unstackSelected.hidden) &&
        (!toggle || toggle.hidden);
    }
  },

  stackName(tab, stackFolders = null) {
    let customName = this.SessionStore.getCustomTabValue(tab, this.NAME_KEY);
    if (customName && customName.trim()) {
      return customName.trim();
    }

    stackFolders ||= this.tabs().filter(candidate => this.isParent(candidate));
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

    let input = document.createElementNS("http://www.w3.org/1999/xhtml", "input");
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
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        finish(true);
      } 
      else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      } 
      else {
        event.stopPropagation();
      }
    });
    input.addEventListener("blur", () => finish(true));

    tabLabel.hidden = true;
    container.insertBefore(input, tabLabel);
    input.focus();
    input.select();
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
    }
    let tabLabel = tabStack.querySelector(".tab-label");
    if (tabLabel) {
      tabLabel.textContent = label;
    }
    let tabIcon = tabStack.querySelector(".tab-icon-image");
    if (tabIcon) {
      let image = tab.getAttribute("image") || tab.image;
      if (image) {
        tabIcon.setAttribute("src", image);
      } else {
        tabIcon.removeAttribute("src");
      }
      tabIcon.hidden = !!folderName;
    }
    if (folderName) {
      let closeBtn = tabStack.querySelector(".tab-close-button");
      if (closeBtn) {
        let badge = document.createElement("span");
        badge.className = "tab-stack-count";
        badge.textContent = this.subtree(tab).length;
        closeBtn.parentNode.insertBefore(badge, closeBtn);
      }
    }
    button.append(tabStack);
    button.addEventListener("contextmenu", () => {
      gBrowser.translateTabContextMenu();
    });
    button.addEventListener("mousedown", event => event.stopPropagation());
    button.addEventListener("dblclick", event => {
      event.preventDefault();
      event.stopPropagation();
      if (folderName && event.button === 0 && !event.target.closest(".tab-close-button")) {
        this.startRenameStack(tab, button);
      }
    });

    button.addEventListener("click", event => {
      event.stopPropagation();

      if (event.target.closest(".tab-close-button")) {
        button._closeRequested = true;
        gBrowser.removeTab(tab);
      }
    });

    button.addEventListener("command", event => {
      event.stopPropagation();
      if (!button._closeRequested && !tab.closing) {
        if (tab == this.topLevelTab(tab)) {
          this._selectingStackRoot = true;
          try {
            gBrowser.selectedTab = tab;
          } finally {
            this._selectingStackRoot = false;
          }
        } else {
          gBrowser.selectedTab = tab;
        }
      }
    });

    // reordering within the stack bar or dragging from regular tab bar
    button.addEventListener("dragstart", event => {
      event.stopPropagation();
      this._draggedStackTab = tab;
      this._draggedButton = button;
      this._isDraggingTab = true;
      button.toggleAttribute("stack-dragging", true);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/x-tab-stack-drag", "true");
      try {
        event.dataTransfer.mozSetDataAt(
          "application/x-moz-tabbrowser-tab",
          tab,
          0
        );
        event.dataTransfer.mozSetDataAt(
          "text/x-moz-text-internal",
          tab.linkedBrowser?.currentURI?.spec || "",
          0
        );
      } 
      catch (e) {}
    });

    button.addEventListener("dragover", event => {
      if (!this.isTabDrag(event)) {
        return;
      }
      let draggedTab = this.getDraggedTab(event);
      if (draggedTab) {
        if ( draggedTab === tab || draggedTab.pinned || draggedTab.closing) {
          return;
        }
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      this._isDraggingTab = true;

      let rect = button.getBoundingClientRect();
      let midX = rect.left + rect.width / 2;
      let dropBefore = event.clientX < midX;

      let row = button.closest(".tab-stack-bar-row");
      if (row) {
        for (let child of row.children) {
          child.removeAttribute("stack-drop-before");
          child.removeAttribute("stack-drop-after");
        }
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
      if ( !draggedTab || draggedTab === tab || draggedTab.pinned || draggedTab.closing ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      let rect = button.getBoundingClientRect();
      let midX = rect.left + rect.width / 2;
      let dropBefore = event.clientX < midX;

      button.removeAttribute("stack-drop-before");
      button.removeAttribute("stack-drop-after");

      let row = button.closest(".tab-stack-bar-row");
      let root = row?.stackRoot;
      if (!root) {
        return;
      }

      if (
        (draggedTab == root || this.parent(draggedTab) == root) &&
        (tab == root || this.parent(tab) == root)
      ) {
        this.moveInStack(draggedTab, tab, dropBefore, root);
      } else {
        this.stack(draggedTab, root);
        if (this.parent(draggedTab) == root) {
          this.moveInStack(draggedTab, tab, dropBefore, root);
        }
      }

      this._draggedStackTab = null;
      this._draggedExternalTab = null;
      this._draggedButton = null;
      this._isDraggingTab = false;
      this._mouseDownOnTab = false;
    });

    button.addEventListener("dragend", event => {
      event.stopPropagation();
      button.removeAttribute("stack-dragging");
      // clear remaining indicators if any
      let row = button.closest(".tab-stack-bar-row");
      if (row) {
        for (let child of row.children) {
          child.removeAttribute("stack-drop-before");
          child.removeAttribute("stack-drop-after");
          child.removeAttribute("stack-dragging");
        }
      }
      this._draggedStackTab = null;
      this._draggedExternalTab = null;
      this._draggedButton = null;
      this._isDraggingTab = false;
      this._mouseDownOnTab = false;
      this.refresh();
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
      if (event.target.closest(".tab-stack-tab")) {
        return;
      }
      if (!this.isTabDrag(event)) {
        return;
      }

      let draggedTab = this.getDraggedTab(event);
      if (draggedTab) {
        if (draggedTab.pinned || draggedTab.closing) {
          return;
        }
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      this._isDraggingTab = true;

      let tabs = row.querySelectorAll(".tab-stack-tab");
      for (let child of tabs) {
        child.removeAttribute("stack-drop-before");
        child.removeAttribute("stack-drop-after");
      }

      if (tabs.length) {
        tabs[tabs.length - 1].toggleAttribute("stack-drop-after", true);
      }
    });

    row.addEventListener("dragleave", event => {
      if (event.target.closest(".tab-stack-tab")) {
        return;
      }
      let related = event.relatedTarget;

      if (!row.contains(related)) {
        for (let child of row.querySelectorAll(".tab-stack-tab")) {
          child.removeAttribute("stack-drop-before");
          child.removeAttribute("stack-drop-after");
        }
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

      for (let child of row.querySelectorAll(".tab-stack-tab")) {
        child.removeAttribute("stack-drop-before");
        child.removeAttribute("stack-drop-after");
      }

      let root = row.stackRoot;
      if (!root) {
        return;
      }

      let lastTab = this.children(root).at(-1);

      if (draggedTab == root || this.parent(draggedTab) == root) {
        if (lastTab && draggedTab !== lastTab) {
          this.moveInStack(draggedTab, lastTab, false, root);
        }
      } else {
        this.stack(draggedTab, root);
      }

      this._draggedStackTab = null;
      this._draggedExternalTab = null;
      this._draggedButton = null;
      this._isDraggingTab = false;
      this._mouseDownOnTab = false;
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

    if (!bar || !container) {
      return;
    }

    if (
      this._renamingElement &&
      container.contains(this._renamingElement)
    ) {
      return;
    }

    let stacks =
      gBrowser.tabContainer.getAttribute("orient") == "horizontal"
        ? this.stackRows()
        : [];

    bar.hidden = !stacks.length;
    if (!stacks.length) {
      container.replaceChildren();
      return;
    }

    let stackFolders = this.tabs().filter(tab => this.isParent(tab));
    let rows = stacks.map(stack => {
      let row = document.createXULElement("hbox");
      row.className = "tab-stack-bar-row";
      row.setAttribute("role", "tablist");
      row.stackRoot = stack[0];
      let currentTab = this.currentStackTab(stack);
      let rowTabs = this.stackBarTabs(stack[0]);
      row.append(
        ...rowTabs.map(tab =>
          this.createStackBarTab(
            tab,
            tab == currentTab,
            tab != stack[0] && this.isParent(tab)
              ? this.stackName(tab, stackFolders)
              : null
          )
        ),
        this.createStackBarNewTabButton(stack[0])
      );
      this._setupStackBarRowDnd(row);
      return row;
    });
    container.replaceChildren(...rows);
  },

  refresh() {
    let isHorizontal =
      gBrowser.tabContainer.getAttribute("orient") == "horizontal";
    let stackFolders = isHorizontal
      ? this.tabs().filter(tab => this.isParent(tab))
      : [];

    for (let tab of this.tabs()) {
      tab.toggleAttribute("stack-child", false);
      tab.toggleAttribute("stack-hidden", false);
      tab.toggleAttribute("stack-current", false);
      tab.toggleAttribute("stack-collapsed", false);
      tab.style.removeProperty("--tab-background-color-selected");
      tab.style.removeProperty("--tab-border-color-selected");
      tab.style.removeProperty("--tab-text-color-selected");
      tab.style.removeProperty("--tab-box-shadow-selected");
      tab.style.setProperty("--stack-depth", 0);
      delete tab.dataset.stackTabCount;
      let existingBadge = tab.querySelector(".tab-stack-count");
      if (existingBadge) existingBadge.remove();
      let tabLabel = tab.querySelector(".tab-label");
      if (tabLabel) {
        tabLabel.textContent = tab.label;
      }
      let tabIcon = tab.querySelector(".tab-icon-image");

      if (tabIcon) {
        let image = tab.getAttribute("image") || tab.image;
        if (image) {
          tabIcon.setAttribute("src", image);
        } 
        else {
          tabIcon.removeAttribute("src");
        }
        tabIcon.hidden = false;
      }

      let root = this.isStacked(tab) ? this.topLevelTab(tab) : null;
      if (root && isHorizontal) {
        let isRep = tab === root;
        let tabCount = this.subtree(root).length;
        tab.toggleAttribute("stack-child", !isRep);
        if (isRep) {
          tab.style.setProperty(
            "--tab-background-color-selected",
            "var(--tab-background-color)"
          );
          tab.style.setProperty(
            "--tab-border-color-selected",
            "var(--tab-border-color)"
          );
          tab.style.setProperty(
            "--tab-text-color-selected",
            "var(--tab-text-color)"
          );
          tab.style.setProperty("--tab-box-shadow-selected", "none");
          if (tabLabel) {
            tabLabel.textContent = this.stackName(root, stackFolders);
          }
          if (tabIcon) {
            tabIcon.hidden = true;
          }
          tab.dataset.stackTabCount = tabCount;
          let closeBtn = tab.querySelector(".tab-close-button");
          if (closeBtn) {
            let badge = document.createElement("span");
            badge.className = "tab-stack-count";
            badge.textContent = tabCount;
            closeBtn.parentNode.insertBefore(badge, closeBtn);
          }
        }
        continue;
      }

      let parent = this.parent(tab);
      let depth = 0;
      let hidden = false;
      while (parent) {
        depth++;
        hidden ||= this.isCollapsed(parent);
        parent = this.parent(parent);
      }

      tab.toggleAttribute("stack-child", depth > 0);
      tab.toggleAttribute("stack-hidden", hidden);
      tab.style.setProperty("--stack-depth", depth);

      let children = this.children(tab);
      if (children.length) {
        let collapsed = this.isCollapsed(tab);
        let tabCount = this.subtree(tab).length;
        tab.toggleAttribute("stack-current", true);
        tab.toggleAttribute("stack-collapsed", collapsed);
        tab.dataset.stackTabCount = tabCount;
        let closeBtn = tab.querySelector(".tab-close-button");
        if (closeBtn) {
          let badge = document.createElement("span");
          badge.className = "tab-stack-count";
          badge.textContent = tabCount;
          closeBtn.parentNode.insertBefore(badge, closeBtn);
        }
      }
    }
    this.renderStackBars();
  },
};

    const updateToolbarOpacity = () => {
      const val = Services.prefs.getIntPref("simple.theme.transparent-toolbar.opacity", 55);
      document.documentElement.style.setProperty("--simple-toolbar-opacity", val + "%");
      document.documentElement.style.setProperty("--toolbar-opacity", val + "%");
      document.documentElement.style.setProperty("--simple-urlbar-opacity", Math.min(100, val + 15) + "%");
      document.documentElement.style.setProperty("--urlbar-opacity", Math.min(100, val + 15) + "%");
    };

    
    updateToolbarOpacity();
    Services.prefs.addObserver("simple.theme.transparent-toolbar.opacity", updateToolbarOpacity);
    window.addEventListener(
      "unload",
      () => {
        Services.prefs.removeObserver(
          "simple.theme.transparent-toolbar.opacity",
          updateToolbarOpacity
        );
      },
      { once: true }
    );

