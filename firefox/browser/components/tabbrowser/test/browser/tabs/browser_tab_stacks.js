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

function folderTabOf(stackId) {
  return gBrowser.tabs.find(tab => tab.stackFolderId == stackId);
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

function openMenuFor(contextTab, { multiselected = false, contextTabs } = {}) {
  TabContextMenu.contextTab = contextTab;
  TabContextMenu.multiselected = multiselected;
  TabContextMenu.contextTabs = contextTabs || [contextTab];
  TabStacks.updateMenu();
}

add_task(async function test_vertical_folders_nest_and_collapse() {
  let tabs = addTabs("about:blank", "about:blank", "about:blank");
  let [first, second, third] = tabs;

  try {
    await withOrientation("vertical", async () => {
      let outer = TabStacks.createStack(tabs);
      let inner = TabStacks.createStack([second, third]);
      Assert.equal(TabStacks.stackOf(first), outer, "first is in the stack");
      Assert.equal(
        TabStacks.parentStack(inner),
        outer,
        "The nested stack is inside the outer one"
      );
      Assert.deepEqual(
        [first, second, third].map(tab =>
          tab.style.getPropertyValue("--stack-depth")
        ),
        ["1", "2", "2"],
        "Every tab is indented by how deeply it is nested"
      );

      gBrowser.selectedTab = first;
      TabStacks.toggle(outer);
      Assert.ok(TabStacks.isCollapsed(outer), "The stack is collapsed");
      let shown = tabs.filter(tab => getComputedStyle(tab).display != "none");
      Assert.deepEqual(
        shown,
        [first],
        "A collapsed stack shows only its active tab, as a folder"
      );
      Assert.ok(first.hasAttribute("stack-collapsed"), "It is drawn collapsed");
      Assert.equal(
        first.querySelector(".tab-label").textContent,
        TabStacks.stackName(outer),
        "The folder shows the stack's name"
      );

      gBrowser.selectedTab = third;
      Assert.ok(
        !TabStacks.isCollapsed(outer),
        "selecting a stack member expands its stack"
      );
      Assert.notEqual(
        getComputedStyle(third).display,
        "none",
        "The selected member is shown again"
      );
    });
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_no_tab_heads_a_stack() {
  let tabs = addTabs(
    "about:blank",
    "about:blank",
    "about:blank",
    "about:blank"
  );
  let [first, second, third, fourth] = tabs;

  try {
    let outer = TabStacks.createStack(tabs);
    let inner = TabStacks.createStack([third, fourth]);
    TabStacks.setStackName(outer, "Research");

    BrowserTestUtils.removeTab(first);
    await TestUtils.waitForTick();
    Assert.equal(
      TabStacks.stackOf(second),
      outer,
      "Closing the stack's first tab leaves the others in it"
    );
    Assert.equal(
      TabStacks.parentStack(inner),
      outer,
      "The nested stack stays where it was"
    );
    Assert.equal(
      TabStacks.stackName(outer),
      "Research",
      "The stack keeps its name"
    );

    TabStacks.removeFromStack(fourth);
    Assert.equal(
      TabStacks.stackOf(fourth),
      outer,
      "Unstacking moves a tab out one level"
    );
    Assert.equal(
      TabStacks.stackOf(third),
      outer,
      "A stack left with one tab is ungrouped"
    );
    Assert.ok(!TabStacks.stackExists(inner), "The emptied stack is gone");

    TabStacks.removeFromStack(fourth);
    Assert.ok(!TabStacks.isStacked(fourth), "Unstacking again takes it out");
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_add_to_nested_stack_from_any_member() {
  for (let selectFirst of [true, false]) {
    let tabs = addTabs(
      "about:blank",
      "about:blank",
      "about:blank",
      "about:blank"
    );
    let [first, second, third, outside] = tabs;

    try {
      TabStacks.createStack([first, second, third]);
      let inner = TabStacks.createStack([second, third]);
      gBrowser.selectedTab = selectFirst ? second : third;

      openMenuFor(outside);
      let stackItem = document.getElementById("context_StackUnderActive");
      Assert.ok(!stackItem.hidden, "The tab can join the active stack");
      Assert.equal(stackItem.label, "Add to Active Tab Stack");
      TabStacks.doMenuCommand("context_StackUnderActive");

      Assert.equal(
        TabStacks.stackOf(outside),
        inner,
        "The tab joins the nested stack whichever of its tabs is selected"
      );
      Assert.deepEqual(
        TabStacks.directTabs(inner),
        [second, third, outside],
        "It is added at the end of the stack"
      );
    } finally {
      removeTabs(tabs);
    }
  }
});

add_task(async function test_horizontal_nested_folder_rows() {
  let tabs = addTabs("about:blank", "about:blank", "about:blank");
  let [first, second, third] = tabs;

  try {
    await withOrientation("horizontal", async () => {
      let outer = TabStacks.createStack(tabs);
      let inner = TabStacks.createStack([second, third]);
      gBrowser.selectedTab = third;

      Assert.equal(
        folderTabOf(outer),
        third,
        "The stack's active tab stands for the stack in the tab bar"
      );
      for (let tab of [first, second]) {
        Assert.equal(
          getComputedStyle(tab).display,
          "none",
          "Other members are not shown in the outer tab bar"
        );
      }
      Assert.deepEqual(
        TabStacks.stackRows(),
        [outer, inner],
        "Nested stacks keep separate expandable rows"
      );

      let stackRows = document.querySelectorAll(".tab-stack-bar-row");
      let outerTabs = stackRows[0].querySelectorAll(".tab-stack-tab");
      let innerTabs = stackRows[1].querySelectorAll(".tab-stack-tab");
      Assert.deepEqual(
        Array.from(outerTabs, button => button.stackId || button.tab),
        [first, inner],
        "The outer row shows its tab and the nested stack"
      );
      Assert.equal(
        outerTabs[1].getAttribute("label"),
        "Stack 2",
        "A nested stack is a folder in its parent's row"
      );
      Assert.ok(
        !outerTabs[1].hasAttribute("selected"),
        "A nested stack folder is never a selected tab"
      );
      Assert.deepEqual(
        Array.from(innerTabs, button => button.getAttribute("label")),
        [second.label, third.label],
        "The nested stack's own row shows its tabs"
      );
      Assert.equal(
        third.querySelector(".tab-icon-image").hidden,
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
        "A stack member keeps its page icon in its row"
      );
    });
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_folder_name_survives_page_title_change() {
  let tabs = addTabs("about:blank", "about:blank");

  try {
    await withOrientation("horizontal", async () => {
      let stack = TabStacks.createStack(tabs);
      TabStacks.setStackName(stack, "Research");
      TabStacks.refresh();
      let folder = folderTabOf(stack);
      let label = folder.querySelector(".tab-label");
      Assert.equal(label.textContent, "Research", "The folder shows its name");

      BrowserTestUtils.startLoadingURIString(
        folder.linkedBrowser,
        "data:text/html,<title>Page title</title>"
      );
      await BrowserTestUtils.browserLoaded(folder.linkedBrowser);
      await TestUtils.waitForCondition(
        () => folder.label == "Page title",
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
  let first = BrowserTestUtils.addTab(gBrowser, "about:blank", {
    skipAnimation: true,
  });
  let firstLabel = first.label;
  let second = BrowserTestUtils.addTab(gBrowser, "about:config", {
    skipAnimation: true,
  });
  let stack = TabStacks.createStack([first, second]);
  gBrowser.selectedTab = first;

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
    getComputedStyle(second).display,
    "none",
    "Other members are not shown in the outer tab bar"
  );
  Assert.equal(
    first.querySelector(".tab-label").textContent,
    "Stack 1",
    "The outer tab bar shows the stack folder name"
  );
  Assert.equal(
    first.label,
    firstLabel,
    "The stack folder name does not replace the tab's real label"
  );
  Assert.deepEqual(
    Array.from(container.querySelectorAll(".tab-stack-tab"), button =>
      button.getAttribute("label")
    ),
    [first.label, second.label],
    "The stack bar preserves the stack's tab order"
  );

  TabStacks.dropItem({ tab: first }, { tab: second }, "after");
  Assert.deepEqual(
    Array.from(
      container.querySelectorAll(".tab-stack-tab"),
      button => button.tab
    ),
    [second, first],
    "Any tab of the stack can be reordered"
  );

  let selectSecond = BrowserTestUtils.waitForEvent(
    gBrowser.tabContainer,
    "TabSelect"
  );
  EventUtils.synthesizeMouseAtCenter(
    container.querySelectorAll(".tab-stack-tab")[0],
    {},
    window
  );
  await selectSecond;
  Assert.equal(
    gBrowser.selectedTab,
    second,
    "A stack-bar tab selects its real tab"
  );
  Assert.equal(
    TabStacks.activeTab(stack),
    second,
    "A stack-bar tab becomes the tab restored when returning to its stack"
  );
  Assert.equal(folderTabOf(stack), second, "It now stands for the stack");

  TabStacks.toggle(stack);
  await TestUtils.waitForCondition(
    () => bar.hidden,
    "Collapsing the stack hides its stack bar"
  );

  TabStacks.toggle(stack);
  BrowserTestUtils.removeTab(second);
  BrowserTestUtils.removeTab(first);
});

add_task(async function test_stack_bar_new_tab_button_adds_to_active_stack() {
  let tabs = addTabs("about:blank", "about:config");
  let [first] = tabs;

  try {
    let stack = TabStacks.createStack(tabs);
    gBrowser.selectedTab = first;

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
    is(TabStacks.stackOf(newTab), stack, "The new tab joins the active stack");
    is(gBrowser.selectedTab, newTab, "The new tab is selected");
    is(
      TabStacks.stackTabs(stack).at(-1),
      newTab,
      "The new tab is appended to the stack"
    );
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_stack_bar_hides_outside_active_stack() {
  let tabs = addTabs("about:blank", "about:config", "about:robots");
  let [first, second, regularTab] = tabs;
  let bar = document.getElementById("tab-stack-bars");

  try {
    await withOrientation("horizontal", async () => {
      TabStacks.createStack([first, second]);
      gBrowser.selectedTab = first;
      await TestUtils.waitForCondition(
        () => !bar.hidden,
        "The active stack's tab bar is shown"
      );

      // A pending mouse/drag state must not keep the previous stack bar visible.
      TabStacks._isDraggingTab = true;
      TabStacks._mouseDownOnTab = true;
      gBrowser.selectedTab = regularTab;
      TabStacks.renderStackBars();
      Assert.ok(
        bar.hidden,
        "The stack bar hides when a regular tab is selected"
      );
    });
  } finally {
    TabStacks._isDraggingTab = false;
    TabStacks._mouseDownOnTab = false;
    removeTabs(tabs);
  }
});

add_task(async function test_folder_returns_to_last_used_tab() {
  let tabs = addTabs(
    "about:blank",
    "about:config",
    "about:robots",
    "about:mozilla",
    "about:license"
  );
  let [firstA, firstB, secondA, secondB, regularTab] = tabs;

  try {
    await withOrientation("horizontal", async () => {
      let firstStack = TabStacks.createStack([firstA, firstB]);
      TabStacks.createStack([secondA, secondB]);
      gBrowser.selectedTab = firstB;
      gBrowser.selectedTab = secondA;
      gBrowser.selectedTab = regularTab;

      let folder = folderTabOf(firstStack);
      Assert.equal(
        folder,
        firstB,
        "The stack's folder is the tab last used in it"
      );
      EventUtils.synthesizeMouseAtCenter(folder, {}, window);
      await TestUtils.waitForCondition(
        () => gBrowser.selectedTab == firstB,
        "Clicking the folder returns to the tab last used in the stack"
      );
    });
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_only_related_tabs_join_active_stack() {
  let pageURL = getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  );
  pageURL += "file_new_tab_page.html";

  let source = await BrowserTestUtils.openNewForegroundTab(gBrowser, pageURL);
  let other = BrowserTestUtils.addTab(gBrowser, "about:config");
  let stack = TabStacks.createStack([source, other]);

  try {
    await withOrientation("horizontal", async () => {
      gBrowser.selectedTab = source;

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
        gBrowser.selectedTab = source;
        let relatedTabPromise = BrowserTestUtils.waitForNewTab(
          gBrowser,
          url => url.includes("#linkclick"),
          true
        );
        await BrowserTestUtils.synthesizeMouseAtCenter(
          "#link_to_example_com",
          click,
          source.linkedBrowser
        );
        let relatedTab = await relatedTabPromise;
        is(relatedTab.openerTab, source, "The link keeps its source tab");
        is(
          TabStacks.stackOf(relatedTab),
          stack,
          "A Ctrl-clicked or middle-clicked link joins its source's stack"
        );
        BrowserTestUtils.removeTab(relatedTab);
      }
    });
  } finally {
    BrowserTestUtils.removeTab(other);
    BrowserTestUtils.removeTab(source);
  }
});

add_task(async function test_script_opened_tabs_join_source_stack() {
  let source = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "data:text/html," +
      [
        '<a id="scripted-link" href="about:blank"',
        "onclick=\"event.preventDefault(); window.open('about:blank', '_blank');\">",
        "Open</a>",
      ].join(" ")
  );
  let other = BrowserTestUtils.addTab(gBrowser, "about:config");
  let stack = TabStacks.createStack([source, other]);

  try {
    gBrowser.selectedTab = source;
    let newTabPromise = BrowserTestUtils.waitForNewTab(
      gBrowser,
      "about:blank",
      true
    );
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "#scripted-link",
      { ctrlKey: true },
      source.linkedBrowser
    );
    let newTab = await newTabPromise;

    is(newTab.openerTab, source, "The scripted tab keeps its source tab");
    is(
      TabStacks.stackOf(newTab),
      stack,
      "A scripted Ctrl-clicked link joins its source stack"
    );
    BrowserTestUtils.removeTab(newTab);
  } finally {
    BrowserTestUtils.removeTab(other);
    BrowserTestUtils.removeTab(source);
  }
});

add_task(async function test_drag_tab_from_regular_tabbar_into_stack_tabbar() {
  let tabs = addTabs("about:blank", "about:config");
  let [first, second] = tabs;
  let stack = TabStacks.createStack(tabs);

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
      gBrowser.selectedTab = first;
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
          TabStacks.stackOf(externalTab) == stack &&
          container.querySelectorAll(".tab-stack-tab").length == 3,
        "externalTab joined the stack and is displayed in the stack bar"
      );
      Assert.deepEqual(
        TabStacks.stackTabs(stack),
        [first, second, externalTab],
        "externalTab was inserted after the second tab"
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
          TabStacks.stackOf(externalTab2) == stack &&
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
          TabStacks.stackOf(externalTab3) == stack &&
          container.querySelectorAll(".tab-stack-tab").length == 5,
        "externalTab3 joined the stack at the end via row drop"
      );
      Assert.equal(
        TabStacks.stackTabs(stack).at(-1),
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
  let [first, second, third, fourth] = tabs;
  let stack = TabStacks.createStack(tabs);
  let nested = TabStacks.createStack([third, fourth]);

  let bar = document.getElementById("tab-stack-bars");
  let container = document.getElementById("tab-stack-bars-container");
  let dragOut = (button, target) => {
    let rect = target.getBoundingClientRect();
    TabStacks._draggedItem = button.stackId
      ? { stackId: button.stackId }
      : { tab: button.tab };
    EventUtils.synthesizeDrop(
      button,
      target,
      [[{ type: "application/x-moz-tabbrowser-tab", data: button.tab }]],
      "move",
      window,
      window,
      { clientX: rect.right + 5, clientY: rect.top + rect.height / 2 }
    );
  };

  try {
    await withOrientation("horizontal", async () => {
      gBrowser.selectedTab = first;
      await TestUtils.waitForCondition(
        () =>
          !bar.hidden &&
          container.querySelectorAll(".tab-stack-tab").length == 3,
        "The stack bar shows two tabs and the nested folder"
      );

      // 1. Drag a tab from the stack bar into the regular tab bar
      dragOut(container.querySelectorAll(".tab-stack-tab")[1], first);
      await TestUtils.waitForCondition(
        () =>
          !TabStacks.isStacked(second) &&
          container.querySelectorAll(".tab-stack-tab").length == 2,
        "The tab was unstacked and removed from the stack bar"
      );
      Assert.notEqual(
        getComputedStyle(second).display,
        "none",
        "The tab is now visible in the regular tab bar"
      );
      Assert.deepEqual(
        TabStacks.stackItems(stack),
        [{ tab: first }, { stackId: nested }],
        "The nested folder stays in the stack"
      );

      // 2. Drag the nested folder out; its tabs come with it.
      dragOut(container.querySelectorAll(".tab-stack-tab")[1], second);
      await TestUtils.waitForCondition(
        () => !TabStacks.parentStack(nested),
        "The nested folder left its parent"
      );
      Assert.deepEqual(
        TabStacks.stackTabs(nested),
        [third, fourth],
        "The nested folder keeps its tabs"
      );
      Assert.ok(
        !TabStacks.isStacked(first),
        "The stack left with one tab was ungrouped"
      );
      Assert.deepEqual(
        inTabOrder(tabs),
        [first, second, third, fourth],
        "The nested folder's tabs move together after the drop target"
      );
      Assert.ok(
        folderTabOf(nested)?.hasAttribute("stack-folder"),
        "The nested folder is now a folder in the regular tab bar"
      );
      Assert.ok(bar.hidden, "The ungrouped stack no longer has a stack bar");
    });
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_drag_stack_in_regular_tabbar() {
  let tabs = addTabs(
    "about:blank",
    "about:config",
    "about:robots",
    "about:mozilla",
    "about:license"
  );
  let [firstA, firstB, secondA, secondB, regular] = tabs;
  let drop = target => {
    let rect = target.getBoundingClientRect();
    TabStacks._onTabStripDrop({
      dataTransfer: { dropEffect: "move" },
      target,
      clientX: rect.right - 1,
      clientY: rect.top + rect.height / 2,
      preventDefault() {},
      stopPropagation() {},
    });
  };

  try {
    await withOrientation("horizontal", async () => {
      let firstStack = TabStacks.createStack([firstA, firstB]);
      let secondStack = TabStacks.createStack([secondA, secondB]);

      TabStacks._draggedExternalTab = folderTabOf(firstStack);
      drop(folderTabOf(secondStack));
      Assert.deepEqual(
        inTabOrder([firstA, firstB, secondA, secondB]),
        [secondA, secondB, firstA, firstB],
        "Dragging a stack in the main tab bar moves all of its tabs after the target stack"
      );
      Assert.equal(
        TabStacks.stackOf(firstB),
        firstStack,
        "The moved tabs remain in their stack"
      );

      TabStacks._draggedExternalTab = regular;
      drop(folderTabOf(secondStack));
      Assert.deepEqual(
        inTabOrder(tabs),
        [secondA, secondB, regular, firstA, firstB],
        "A tab dropped beside a stack is placed beside the whole stack"
      );
      Assert.ok(!TabStacks.isStacked(regular), "It stays out of the stack");

      TabStacks._draggedExternalTab = regular;
      let folder = folderTabOf(firstStack);
      let rect = folder.getBoundingClientRect();
      TabStacks._onTabStripDrop({
        dataTransfer: { dropEffect: "move" },
        target: folder,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        preventDefault() {},
        stopPropagation() {},
      });
      Assert.equal(
        TabStacks.stackOf(regular),
        firstStack,
        "A tab dropped on the middle of a folder goes into it"
      );
    });
  } finally {
    TabStacks._draggedExternalTab = null;
    removeTabs(tabs);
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

    openMenuFor(tab2, { multiselected: true, contextTabs: tabs });
    TabStacks.doMenuCommand("context_StackSelectedTabs");
    let stack = TabStacks.stackOf(tab1);
    Assert.ok(stack, "The tabs are stacked");
    Assert.deepEqual(
      TabStacks.directTabs(stack),
      tabs,
      "Every selected tab is an equal member of the new stack"
    );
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

    TabStacks.unstackItems(tabs);
    for (let tab of tabs) {
      Assert.ok(!TabStacks.isStacked(tab), "Tab is unstacked");
    }
  } finally {
    removeTabs(tabs);
  }
});

add_task(async function test_multiselect_stack_context_menu() {
  let tabs = addTabs("about:blank", "about:robots");
  let [tab1, tab2] = tabs;

  let stackUnderActive = document.getElementById("context_StackUnderActive");
  let stackSelected = document.getElementById("context_StackSelectedTabs");
  let unstack = document.getElementById("context_Unstack");
  let unstackSelected = document.getElementById("context_UnstackSelectedTabs");

  try {
    // 1. Single tab context menu
    gBrowser.selectedTab = tab1;
    openMenuFor(tab2);
    Assert.ok(
      !stackUnderActive.hidden,
      "Stacking with the active tab is offered for a single unstacked tab"
    );
    Assert.equal(stackUnderActive.label, "Stack With Active Tab");
    Assert.ok(
      stackSelected.hidden,
      "Stack Selected Tabs is hidden for single tab"
    );

    // 2. Multiselected context menu (unstacked)
    openMenuFor(tab2, { multiselected: true, contextTabs: tabs });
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
    TabStacks.createStack(tabs);
    openMenuFor(tab2, { multiselected: true, contextTabs: tabs });
    Assert.ok(
      stackSelected.hidden,
      "Stack Selected Tabs is hidden when the selected tabs already are the whole stack"
    );
    Assert.ok(
      !unstackSelected.hidden,
      "Unstack Selected Tabs is visible when selected tabs are in a stack"
    );

    // 4. Unstack via context menu command
    TabStacks.doMenuCommand("context_UnstackSelectedTabs");
    Assert.ok(!TabStacks.isStacked(tab1), "Tab 1 unstacked");
    Assert.ok(!TabStacks.isStacked(tab2), "Tab 2 unstacked");
  } finally {
    removeTabs(tabs);
  }
});
