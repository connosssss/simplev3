/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// testing is automated

function addTabs(...urls) {
  return urls.map(url =>
    BrowserTestUtils.addTab(gBrowser, url, { skipAnimation: true })
  );
}

function removeTabs(tabs) {
  for (let tab of tabs.toReversed()) {
    if (!tab.closing && gBrowser.tabs.includes(tab)) {
      BrowserTestUtils.removeTab(tab);
    }
  }
}

function inTabOrder(tabs) {
  return [...tabs].sort(
    (a, b) => gBrowser.tabs.indexOf(a) - gBrowser.tabs.indexOf(b)
  );
}

async function withOrientation(orient, callback) {
  let tabContainer = gBrowser.tabContainer;
  let originalOrientation = tabContainer.getAttribute("orient");
  tabContainer.setAttribute("orient", orient);
  TabStacks.refresh();
  try {
    await callback();
  } finally {
    TabStacks._resetDragState();
    if (originalOrientation) {
      tabContainer.setAttribute("orient", originalOrientation);
    } else {
      tabContainer.removeAttribute("orient");
    }
    TabStacks.refresh();
  }
}

add_task(async function test_vertical_folders_nest_and_collapse() {
  let tabs = addTabs("about:blank", "about:blank", "about:blank");
  let [parent, child, grandchild] = tabs;

  try {
    await withOrientation("vertical", async () => {
      TabStacks.stack(child, parent);
      TabStacks.stack(grandchild, child);
      Assert.equal(TabStacks.parent(child), parent, "child is in parent");
      Assert.equal(
        TabStacks.parent(grandchild),
        child,
        "grandchild is in child's nested folder"
      );
      Assert.equal(
        child.style.getPropertyValue("--stack-depth"),
        "1",
        "child is one level deep"
      );
      Assert.equal(
        grandchild.style.getPropertyValue("--stack-depth"),
        "2",
        "A nested folder's tabs are one level deeper"
      );

      TabStacks.toggle(parent);
      Assert.ok(parent.hasAttribute("stack-collapsed"), "parent is collapsed");
      for (let tab of [child, grandchild]) {
        Assert.ok(
          tab.hasAttribute("stack-hidden"),
          "collapsing a parent hides its descendants"
        );
        Assert.equal(
          getComputedStyle(tab).display,
          "none",
          "A collapsed folder's tabs are not shown"
        );
      }
      Assert.notEqual(
        getComputedStyle(parent).display,
        "none",
        "A collapsed folder's own tab stays visible"
      );

      gBrowser.selectedTab = grandchild;
      Assert.ok(
        !TabStacks.isCollapsed(parent),
        "selecting a stack member expands its stack"
      );
      Assert.notEqual(
        getComputedStyle(grandchild).display,
        "none",
        "The selected member is shown again"
      );
    });
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_closing_a_folder_tab_keeps_its_folder() {
  let tabs = addTabs(
    "about:blank",
    "about:blank",
    "about:blank",
    "about:blank"
  );
  let [parent, child, grandchild, sibling] = tabs;

  try {
    TabStacks.stack(child, parent);
    TabStacks.stack(grandchild, child);
    TabStacks.stack(sibling, parent);
    TabStacks.setCustomStackName(parent, "Research");

    BrowserTestUtils.removeTab(parent);
    Assert.ok(!TabStacks.isChild(child), "The first member takes the folder");
    Assert.equal(
      TabStacks.parent(sibling),
      child,
      "The other members move into the new folder tab"
    );
    Assert.equal(
      TabStacks.parent(grandchild),
      child,
      "The new folder tab keeps its own members"
    );
    Assert.equal(
      TabStacks.stackName(child),
      "Research",
      "The folder keeps its name"
    );

    TabStacks.unstack(grandchild);
    Assert.ok(
      !TabStacks.isStacked(grandchild),
      "unstack removes the child from its stack"
    );
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_horizontal_nested_folder_rows() {
  let tabs = addTabs("about:blank", "about:blank", "about:blank");
  let [parent, child, grandchild] = tabs;

  try {
    await withOrientation("horizontal", async () => {
      TabStacks.stack(child, parent);
      TabStacks.stack(grandchild, child);
      gBrowser.selectedTab = grandchild;

      Assert.ok(parent.hasAttribute("stack-folder"), "parent is a folder tab");
      for (let tab of [child, grandchild]) {
        Assert.ok(
          tab.hasAttribute("stack-child"),
          "Members are stack children"
        );
        Assert.equal(
          getComputedStyle(tab).display,
          "none",
          "Members are not shown in the outer tab bar"
        );
      }
      Assert.deepEqual(
        TabStacks.stackRows(),
        [
          [parent, child],
          [child, grandchild],
        ],
        "Nested stacks keep separate expandable rows"
      );

      let stackRows = document.querySelectorAll(".tab-stack-bar-row");
      let outerTabs = stackRows[0].querySelectorAll(".tab-stack-tab");
      let innerTabs = stackRows[1].querySelectorAll(".tab-stack-tab");
      Assert.equal(
        outerTabs[1].getAttribute("label"),
        "Stack 2",
        "A nested stack is a folder in its parent's row"
      );
      Assert.ok(
        !outerTabs[1].hasAttribute("stack-current"),
        "A nested stack folder is never an active tab"
      );
      Assert.ok(
        !outerTabs[1].hasAttribute("selected"),
        "A nested stack folder does not mirror its member's selection"
      );
      Assert.equal(
        innerTabs[0].getAttribute("label"),
        child.label,
        "A nested stack's own row shows its real page title"
      );
      Assert.equal(
        parent.querySelector(".tab-icon-image").hidden,
        true,
        "The outer stack folder has no icon"
      );
      Assert.equal(
        outerTabs[1].querySelector(".tab-icon-image").hidden,
        true,
        "A nested stack folder has no icon"
      );
      Assert.equal(
        innerTabs[0].querySelector(".tab-icon-image").hidden,
        false,
        "A stack member keeps its page icon in its own row"
      );
    });
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_folder_name_survives_page_title_change() {
  let tabs = addTabs("about:blank", "about:blank");
  let [parent, child] = tabs;

  try {
    await withOrientation("horizontal", async () => {
      TabStacks.stack(child, parent);
      TabStacks.setCustomStackName(parent, "Research");
      TabStacks.refresh();
      let label = parent.querySelector(".tab-label");
      Assert.equal(label.textContent, "Research", "The folder shows its name");

      BrowserTestUtils.startLoadingURIString(
        parent.linkedBrowser,
        "data:text/html,<title>Page title</title>"
      );
      await BrowserTestUtils.browserLoaded(parent.linkedBrowser);
      await TestUtils.waitForCondition(
        () => parent.label == "Page title",
        "The page title reaches the tab"
      );
      Assert.equal(
        label.textContent,
        "Research",
        "The folder keeps its name when its page title changes"
      );
    });
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_active_stack_gets_a_stack_bar() {
  let parent = BrowserTestUtils.addTab(gBrowser, "about:blank", {
    skipAnimation: true,
  });
  let parentLabel = parent.label;
  let child = BrowserTestUtils.addTab(gBrowser, "about:config", {
    skipAnimation: true,
  });
  TabStacks.stack(child, parent);
  gBrowser.selectedTab = parent;

  let bar = document.getElementById("tab-stack-bars");
  let container = document.getElementById("tab-stack-bars-container");
  await TestUtils.waitForCondition(
    () =>
      !bar.hidden && container.querySelectorAll(".tab-stack-tab").length == 2,
    "The active stack's tabs are shown in a stack bar"
  );
  Assert.equal(
    container.querySelector(".tab-stack-tab > .tab-stack").tagName,
    "stack",
    "The stack bar uses the regular tab visual structure"
  );
  Assert.equal(
    getComputedStyle(child).display,
    "none",
    "Stack children are not shown in the outer tab bar"
  );
  Assert.equal(
    parent.querySelector(".tab-label").textContent,
    "Stack 1",
    "The outer tab bar shows the stack folder name"
  );
  Assert.equal(
    parent.label,
    parentLabel,
    "The stack folder name does not replace the tab's real label"
  );
  Assert.ok(
    !container.querySelector(".tab-stack-tab").hasAttribute("stack-current"),
    "Expanded stack tabs do not render as nested stack folders"
  );
  Assert.ok(
    !parent.hasAttribute("stack-current"),
    "The outer stack folder is never an active tab"
  );
  Assert.deepEqual(
    Array.from(container.querySelectorAll(".tab-stack-tab"), button =>
      button.getAttribute("label")
    ),
    [parent.label, child.label],
    "The stack bar preserves the stack's tab order"
  );

  TabStacks.moveInStack(parent, child, false, parent);
  Assert.deepEqual(
    Array.from(
      container.querySelectorAll(".tab-stack-tab"),
      button => button.tab
    ),
    [child, parent],
    "The stack's original root can be reordered like every other member"
  );

  let selectChild = BrowserTestUtils.waitForEvent(
    gBrowser.tabContainer,
    "TabSelect"
  );
  EventUtils.synthesizeMouseAtCenter(
    container.querySelectorAll(".tab-stack-tab")[0],
    {},
    window
  );
  await selectChild;
  Assert.equal(
    gBrowser.selectedTab,
    child,
    "A stack-bar tab selects its real tab"
  );
  Assert.equal(
    TabStacks.lastSelectedStackTab(parent),
    child,
    "A stack-bar tab becomes the tab restored when returning to its stack"
  );

  TabStacks.toggle(parent);
  await TestUtils.waitForCondition(
    () => bar.hidden,
    "Collapsing the stack hides its stack bar"
  );

  TabStacks.toggle(parent);
  BrowserTestUtils.removeTab(child);
  BrowserTestUtils.removeTab(parent);
});

add_task(async function test_stack_bar_new_tab_button_adds_to_active_stack() {
  let tabs = addTabs("about:blank", "about:config");
  let [parent, child] = tabs;

  try {
    TabStacks.stack(child, parent);
    gBrowser.selectedTab = parent;

    let bar = document.getElementById("tab-stack-bars");
    let container = document.getElementById("tab-stack-bars-container");
    await TestUtils.waitForCondition(
      () => !bar.hidden,
      "The stack bar is visible before opening a tab"
    );

    let button = container.querySelector(".tab-stack-newtab-button");
    is(
      button,
      container.lastElementChild.lastElementChild,
      "The button follows the stack tabs"
    );

    let newTabPromise = BrowserTestUtils.waitForEvent(
      gBrowser.tabContainer,
      "TabOpen"
    ).then(event => event.target);
    EventUtils.synthesizeMouseAtCenter(button, {}, window);
    let newTab = await newTabPromise;
    tabs.push(newTab);

    await TestUtils.waitForCondition(
      () => container.querySelectorAll(".tab-stack-tab").length == 3,
      "The new tab is immediately rendered in the stack bar"
    );
    await TestUtils.waitForCondition(() => {
      let stackTab = container.querySelectorAll(".tab-stack-tab")[2];
      return (
        stackTab.getAttribute("label") == newTab.label &&
        stackTab.querySelector(".tab-label").textContent == newTab.label &&
        stackTab.querySelector(".tab-icon-image").hasAttribute("fadein") &&
        stackTab.querySelector(".tab-close-button").hasAttribute("fadein")
      );
    }, "The new tab's label, favicon, and close button render after its fade-in");
    is(TabStacks.parent(newTab), parent, "The new tab joins the active stack");
    is(gBrowser.selectedTab, newTab, "The new tab is selected");
    is(
      TabStacks.stackTabs(parent).at(-1),
      newTab,
      "The new tab is appended to the stack"
    );
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_stack_bar_hides_outside_active_stack() {
  let parent = BrowserTestUtils.addTab(gBrowser, "about:blank", {
    skipAnimation: true,
  });
  let child = BrowserTestUtils.addTab(gBrowser, "about:config", {
    skipAnimation: true,
  });
  let regularTab = BrowserTestUtils.addTab(gBrowser, "about:robots", {
    skipAnimation: true,
  });
  let originalOrientation = gBrowser.tabContainer.getAttribute("orient");
  let bar = document.getElementById("tab-stack-bars");

  try {
    gBrowser.tabContainer.setAttribute("orient", "horizontal");
    TabStacks.stack(child, parent);
    gBrowser.selectedTab = parent;
    await TestUtils.waitForCondition(
      () => !bar.hidden,
      "The active stack's tab bar is shown"
    );

    // A pending mouse/drag state must not keep the previous stack bar visible.
    TabStacks._isDraggingTab = true;
    TabStacks._mouseDownOnTab = true;
    gBrowser.selectedTab = regularTab;
    TabStacks.renderStackBars();
    Assert.ok(bar.hidden, "The stack bar hides when a regular tab is selected");
  } finally {
    TabStacks._isDraggingTab = false;
    TabStacks._mouseDownOnTab = false;
    if (originalOrientation) {
      gBrowser.tabContainer.setAttribute("orient", originalOrientation);
    } else {
      gBrowser.tabContainer.removeAttribute("orient");
    }
  }

  BrowserTestUtils.removeTab(regularTab);
  BrowserTestUtils.removeTab(child);
  BrowserTestUtils.removeTab(parent);
});

add_task(async function test_stack_remembers_its_last_selected_tab() {
  let firstParent = BrowserTestUtils.addTab(gBrowser, "about:blank");
  let firstChild = BrowserTestUtils.addTab(gBrowser, "about:config");
  let secondParent = BrowserTestUtils.addTab(gBrowser, "about:robots");
  let secondChild = BrowserTestUtils.addTab(gBrowser, "about:mozilla");
  let regularTab = BrowserTestUtils.addTab(gBrowser, "about:license");

  TabStacks.stack(firstChild, firstParent);
  TabStacks.stack(secondChild, secondParent);
  gBrowser.selectedTab = firstChild;

  gBrowser.selectedTab = secondParent;
  Assert.ok(
    !firstParent.hasAttribute("stack-current"),
    "Switching stacks does not make the first stack folder active"
  );

  gBrowser.selectedTab = regularTab;
  Assert.ok(
    !firstParent.hasAttribute("stack-current"),
    "Switching to a regular tab does not make the stack folder active"
  );

  gBrowser.selectedTab = firstParent;
  Assert.equal(
    gBrowser.selectedTab,
    firstChild,
    "Returning to the stack selects the tab that was last active in it"
  );

  BrowserTestUtils.removeTab(regularTab);
  BrowserTestUtils.removeTab(secondChild);
  BrowserTestUtils.removeTab(secondParent);
  BrowserTestUtils.removeTab(firstChild);
  BrowserTestUtils.removeTab(firstParent);
});

add_task(async function test_only_related_tabs_join_active_stack() {
  let pageURL = getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  );
  pageURL += "file_new_tab_page.html";

  let parent = await BrowserTestUtils.openNewForegroundTab(gBrowser, pageURL);
  let child = BrowserTestUtils.addTab(gBrowser, "about:config");
  TabStacks.stack(child, parent);
  let originalOrientation = gBrowser.tabContainer.getAttribute("orient");

  try {
    gBrowser.tabContainer.setAttribute("orient", "horizontal");
    gBrowser.selectedTab = parent;

    let newTabPromise = BrowserTestUtils.waitForEvent(
      gBrowser.tabContainer,
      "TabOpen"
    ).then(event => event.target);
    BrowserCommands.openTab();
    let newTab = await newTabPromise;
    is(newTab.openerTab, null, "The new-tab button has no source tab");
    ok(
      !TabStacks.isStacked(newTab),
      "The new-tab button opens outside a stack"
    );
    BrowserTestUtils.removeTab(newTab);

    for (let click of [{ ctrlKey: true }, { button: 1 }]) {
      gBrowser.selectedTab = parent;
      let relatedTabPromise = BrowserTestUtils.waitForNewTab(
        gBrowser,
        url => url.includes("#linkclick"),
        true
      );
      await BrowserTestUtils.synthesizeMouseAtCenter(
        "#link_to_example_com",
        click,
        parent.linkedBrowser
      );
      let relatedTab = await relatedTabPromise;
      is(relatedTab.openerTab, parent, "The link keeps its source tab");
      is(
        TabStacks.parent(relatedTab),
        parent,
        "A Ctrl-clicked or middle-clicked link joins the horizontal stack"
      );
      BrowserTestUtils.removeTab(relatedTab);
    }
  } finally {
    if (originalOrientation) {
      gBrowser.tabContainer.setAttribute("orient", originalOrientation);
    } else {
      gBrowser.tabContainer.removeAttribute("orient");
    }
  }

  BrowserTestUtils.removeTab(child);
  BrowserTestUtils.removeTab(parent);
});

add_task(async function test_script_opened_tabs_join_source_stack() {
  let parent = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "data:text/html," +
      [
        '<a id="scripted-link" href="about:blank"',
        "onclick=\"event.preventDefault(); window.open('about:blank', '_blank');\">",
        "Open</a>",
      ].join(" ")
  );
  let child = BrowserTestUtils.addTab(gBrowser, "about:config");
  TabStacks.stack(child, parent);

  try {
    gBrowser.selectedTab = parent;
    let newTabPromise = BrowserTestUtils.waitForNewTab(
      gBrowser,
      "about:blank",
      true
    );
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "#scripted-link",
      { ctrlKey: true },
      parent.linkedBrowser
    );
    let newTab = await newTabPromise;

    is(newTab.openerTab, parent, "The scripted tab keeps its source tab");
    is(
      TabStacks.parent(newTab),
      parent,
      "A scripted Ctrl-clicked link joins its source stack"
    );
    BrowserTestUtils.removeTab(newTab);
  } finally {
    BrowserTestUtils.removeTab(child);
    BrowserTestUtils.removeTab(parent);
  }
});

add_task(async function test_drag_tab_from_regular_tabbar_into_stack_tabbar() {
  let tabs = addTabs("about:blank", "about:config");
  let [parent, child] = tabs;
  TabStacks.stack(child, parent);

  let bar = document.getElementById("tab-stack-bars");
  let container = document.getElementById("tab-stack-bars-container");
  let dropTab = (tab, target, clientX) => {
    let rect = target.getBoundingClientRect();
    EventUtils.synthesizeDrop(
      tab,
      target,
      [[{ type: "application/x-moz-tabbrowser-tab", data: tab }]],
      "move",
      window,
      window,
      { clientX: clientX(rect), clientY: rect.top + rect.height / 2 }
    );
  };

  try {
    await withOrientation("horizontal", async () => {
      gBrowser.selectedTab = parent;
      await TestUtils.waitForCondition(
        () =>
          !bar.hidden &&
          container.querySelectorAll(".tab-stack-tab").length == 2,
        "The active stack's tabs are shown in a stack bar"
      );

      // 1. Drop after a button in the stack bar
      let [externalTab] = addTabs("about:robots");
      tabs.push(externalTab);
      ok(!TabStacks.isStacked(externalTab), "externalTab is not in a stack");
      dropTab(
        externalTab,
        container.querySelectorAll(".tab-stack-tab")[1],
        rect => rect.left + rect.width * 0.75
      );
      await TestUtils.waitForCondition(
        () =>
          TabStacks.parent(externalTab) == parent &&
          container.querySelectorAll(".tab-stack-tab").length == 3,
        "externalTab joined the stack and is displayed in the stack bar"
      );
      Assert.deepEqual(
        TabStacks.stackTabs(parent),
        [parent, child, externalTab],
        "externalTab was inserted after the child tab"
      );

      // 2. Drop before the first button
      let [externalTab2] = addTabs("about:mozilla");
      tabs.push(externalTab2);
      dropTab(
        externalTab2,
        container.querySelectorAll(".tab-stack-tab")[0],
        rect => rect.left + rect.width * 0.25
      );
      await TestUtils.waitForCondition(
        () =>
          TabStacks.parent(externalTab2) == parent &&
          container.querySelectorAll(".tab-stack-tab").length == 4,
        "externalTab2 joined the stack at the beginning"
      );
      Assert.equal(
        container.querySelector(".tab-stack-tab").tab,
        externalTab2,
        "externalTab2 is now the first tab in the stack bar"
      );

      // 3. Drop onto empty area of stack bar row (appends to end)
      let [externalTab3] = addTabs("about:license");
      tabs.push(externalTab3);
      dropTab(
        externalTab3,
        container.querySelector(".tab-stack-bar-row"),
        rect => rect.right - 5
      );
      await TestUtils.waitForCondition(
        () =>
          TabStacks.parent(externalTab3) == parent &&
          container.querySelectorAll(".tab-stack-tab").length == 5,
        "externalTab3 joined the stack at the end via row drop"
      );
      Assert.equal(
        TabStacks.stackTabs(parent).at(-1),
        externalTab3,
        "externalTab3 was appended to the end of the stack"
      );

      // 4. Dropping a pinned tab is rejected
      let [pinnedTab] = addTabs("about:config");
      tabs.push(pinnedTab);
      gBrowser.pinTab(pinnedTab);
      dropTab(
        pinnedTab,
        container.querySelector(".tab-stack-bar-row"),
        rect => rect.right - 5
      );
      Assert.ok(
        !TabStacks.isStacked(pinnedTab),
        "Pinned tab was not added to stack"
      );
      Assert.equal(
        container.querySelectorAll(".tab-stack-tab").length,
        5,
        "Stack count remained unchanged after pinned tab drop attempt"
      );
    });
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_drag_tab_from_stack_tabbar_to_regular_tabbar() {
  let tabs = addTabs(
    "about:blank",
    "about:config",
    "about:robots",
    "about:mozilla"
  );
  let [parent, child, nested, nestedChild] = tabs;
  TabStacks.stack(child, parent);
  TabStacks.stack(nested, parent);
  TabStacks.stack(nestedChild, nested);

  let bar = document.getElementById("tab-stack-bars");
  let container = document.getElementById("tab-stack-bars-container");
  let dragOut = (button, tab, target) => {
    let rect = target.getBoundingClientRect();
    TabStacks._draggedStackTab = tab;
    EventUtils.synthesizeDrop(
      button,
      target,
      [[{ type: "application/x-moz-tabbrowser-tab", data: tab }]],
      "move",
      window,
      window,
      { clientX: rect.right + 5, clientY: rect.top + rect.height / 2 }
    );
  };

  try {
    await withOrientation("horizontal", async () => {
      gBrowser.selectedTab = parent;
      await TestUtils.waitForCondition(
        () =>
          !bar.hidden &&
          container.querySelectorAll(".tab-stack-tab").length == 3,
        "The stack bar shows the folder's tab, child and nested folder"
      );

      // 1. Drag child from the stack bar into the regular tab bar
      dragOut(container.querySelectorAll(".tab-stack-tab")[1], child, parent);
      await TestUtils.waitForCondition(
        () =>
          !TabStacks.isStacked(child) &&
          container.querySelectorAll(".tab-stack-tab").length == 2,
        "child was unstacked and removed from the stack bar"
      );
      Assert.notEqual(
        getComputedStyle(child).display,
        "none",
        "child is now visible in the regular tab bar"
      );
      Assert.deepEqual(
        TabStacks.stackTabs(parent),
        [parent, nested],
        "The nested folder stays in the stack"
      );

      // 2. Drag the nested folder out; its tabs come with it.
      dragOut(container.querySelectorAll(".tab-stack-tab")[1], nested, child);
      await TestUtils.waitForCondition(
        () => !TabStacks.isChild(nested),
        "The nested folder left its parent"
      );
      Assert.equal(
        TabStacks.parent(nestedChild),
        nested,
        "The nested folder keeps its tabs"
      );
      Assert.deepEqual(
        inTabOrder(tabs),
        [parent, child, nested, nestedChild],
        "The nested folder's tabs move together after the drop target"
      );
      Assert.ok(
        nested.hasAttribute("stack-folder"),
        "The nested folder is now a folder in the regular tab bar"
      );
      Assert.ok(bar.hidden, "The emptied folder no longer has a stack bar");
    });
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_drag_stack_in_regular_tabbar() {
  let first = BrowserTestUtils.addTab(gBrowser, "about:blank", {
    skipAnimation: true,
  });
  let firstChild = BrowserTestUtils.addTab(gBrowser, "about:config", {
    skipAnimation: true,
  });
  let second = BrowserTestUtils.addTab(gBrowser, "about:robots", {
    skipAnimation: true,
  });
  let secondChild = BrowserTestUtils.addTab(gBrowser, "about:mozilla", {
    skipAnimation: true,
  });
  let regular = BrowserTestUtils.addTab(gBrowser, "about:license", {
    skipAnimation: true,
  });
  let originalOrientation = gBrowser.tabContainer.getAttribute("orient");

  try {
    gBrowser.tabContainer.setAttribute("orient", "horizontal");
    TabStacks.stack(firstChild, first);
    TabStacks.stack(secondChild, second);
    TabStacks._draggedExternalTab = first;

    let rect = second.getBoundingClientRect();
    TabStacks._onTabStripDrop({
      dataTransfer: { dropEffect: "move" },
      target: second,
      clientX: rect.right,
      clientY: rect.top + rect.height / 2,
      preventDefault() {},
      stopPropagation() {},
    });

    Assert.deepEqual(
      [first, firstChild, second, secondChild].sort(
        (a, b) => gBrowser.tabs.indexOf(a) - gBrowser.tabs.indexOf(b)
      ),
      [second, secondChild, first, firstChild],
      "Dragging a stack in the main tab bar moves all of its tabs after the target stack"
    );
    Assert.equal(
      TabStacks.parent(firstChild),
      first,
      "The moved tabs remain in their stack"
    );

    TabStacks._draggedExternalTab = regular;
    rect = second.getBoundingClientRect();
    TabStacks._onTabStripDrop({
      dataTransfer: { dropEffect: "move" },
      target: second,
      clientX: rect.right,
      clientY: rect.top + rect.height / 2,
      preventDefault() {},
      stopPropagation() {},
    });

    Assert.deepEqual(
      [first, firstChild, second, secondChild, regular].sort(
        (a, b) => gBrowser.tabs.indexOf(a) - gBrowser.tabs.indexOf(b)
      ),
      [second, secondChild, regular, first, firstChild],
      "A tab dropped beside a stack is placed beside the whole stack"
    );
  } finally {
    TabStacks._draggedExternalTab = null;
    if (originalOrientation) {
      gBrowser.tabContainer.setAttribute("orient", originalOrientation);
    } else {
      gBrowser.tabContainer.removeAttribute("orient");
    }
    BrowserTestUtils.removeTab(regular);
    BrowserTestUtils.removeTab(secondChild);
    BrowserTestUtils.removeTab(second);
    BrowserTestUtils.removeTab(firstChild);
    BrowserTestUtils.removeTab(first);
  }
});

add_task(async function test_stack_multiselected_tabs() {
  let tabs = addTabs("about:blank", "about:robots", "about:mozilla");
  let [tab1, tab2, tab3] = tabs;

  try {
    gBrowser.selectedTab = tab1;
    for (let tab of tabs) {
      gBrowser.addToMultiSelectedTabs(tab);
    }
    Assert.equal(
      gBrowser.multiSelectedTabsCount,
      3,
      "Three tabs are multiselected"
    );

    TabStacks.stackSelectedTabs(tabs);
    Assert.ok(TabStacks.isParent(tab1), "The selected tab holds the stack");
    Assert.equal(TabStacks.parent(tab2), tab1, "Second tab is in the stack");
    Assert.equal(TabStacks.parent(tab3), tab1, "Third tab is in the stack");
    Assert.ok(tab2.hasAttribute("stack-child"), "Second tab is child");
    Assert.ok(tab3.hasAttribute("stack-child"), "Third tab is child");
    Assert.equal(
      gBrowser.multiSelectedTabsCount,
      0,
      "Multiselection cleared after stacking"
    );
    Assert.deepEqual(inTabOrder(tabs), tabs, "The stack's tabs are contiguous");
    Assert.equal(
      gBrowser.tabs.indexOf(tab3),
      gBrowser.tabs.indexOf(tab1) + 2,
      "Nothing sits between the stacked tabs"
    );

    TabStacks.unstackSelectedTabs(tabs);
    for (let tab of tabs) {
      Assert.ok(!TabStacks.isStacked(tab), "Tab is unstacked");
    }
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_multiselect_stack_context_menu() {
  let tab1 = BrowserTestUtils.addTab(gBrowser, "about:blank");
  let tab2 = BrowserTestUtils.addTab(gBrowser, "about:robots");

  let stackUnderActive = document.getElementById("context_StackUnderActive");
  let stackSelected = document.getElementById("context_StackSelectedTabs");
  let unstack = document.getElementById("context_Unstack");
  let unstackSelected = document.getElementById("context_UnstackSelectedTabs");

  // 1. Single tab context menu
  TabContextMenu.contextTab = tab2;
  TabContextMenu.multiselected = false;
  gBrowser.selectedTab = tab1;
  TabStacks.updateMenu();

  Assert.ok(
    !stackUnderActive.hidden,
    "Stack Under Active Tab is visible for single unstacked non-active tab"
  );
  Assert.ok(
    stackSelected.hidden,
    "Stack Selected Tabs is hidden for single tab"
  );

  // 2. Multiselected context menu (unstacked)
  TabContextMenu.contextTab = tab2;
  TabContextMenu.multiselected = true;
  TabContextMenu.contextTabs = [tab1, tab2];
  TabStacks.updateMenu();

  Assert.ok(
    stackUnderActive.hidden,
    "Stack Under Active Tab is hidden when tabs are multiselected"
  );
  Assert.ok(
    !stackSelected.hidden,
    "Stack Selected Tabs is visible when tabs are multiselected"
  );
  Assert.ok(
    unstackSelected.hidden,
    "Unstack Selected Tabs is hidden when none are stacked"
  );
  Assert.ok(
    unstack.hidden,
    "Unstack Tab is hidden when tabs are multiselected"
  );

  // 3. Stack them and check menu again
  TabStacks.stackSelectedTabs([tab1, tab2]);
  TabContextMenu.contextTab = tab2;
  TabContextMenu.multiselected = true;
  TabContextMenu.contextTabs = [tab1, tab2];
  TabStacks.updateMenu();

  Assert.ok(
    stackSelected.hidden,
    "Stack Selected Tabs is hidden when all selected tabs are already in the stack"
  );
  Assert.ok(
    !unstackSelected.hidden,
    "Unstack Selected Tabs is visible when selected tabs are in a stack"
  );

  // 4. Unstack via context menu command
  TabStacks.unstackSelectedTabs([tab1, tab2]);
  Assert.ok(!TabStacks.isStacked(tab1), "Tab 1 unstacked");
  Assert.ok(!TabStacks.isStacked(tab2), "Tab 2 unstacked");

  BrowserTestUtils.removeTab(tab2);
  BrowserTestUtils.removeTab(tab1);
});
