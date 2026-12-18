/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

add_task(async function test_stack_restores_active_tab() {
  let first = BrowserTestUtils.addTab(gBrowser, "data:,stack-first");
  let second = BrowserTestUtils.addTab(gBrowser, "data:,stack-second");
  let third = BrowserTestUtils.addTab(gBrowser, "data:,stack-third");
  let other = BrowserTestUtils.addTab(gBrowser, "data:,other-tab");

  registerCleanupFunction(async () => {
    for (let tab of [third, second, first, other]) {
      if (!tab.closing && tab.isConnected) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  });

  let stack = TabStacks.createStack([first, second, third]);
  let nested = TabStacks.createStack([second, third]);
  await BrowserTestUtils.switchTab(gBrowser, third);
  await BrowserTestUtils.switchTab(gBrowser, other);

  is(
    TabStacks.activeTab(stack),
    third,
    "The stack remembers its last active nested tab"
  );
  TabStacks.selectStack(stack);
  is(
    gBrowser.selectedTab,
    third,
    "Selecting a stack restores its last active nested tab"
  );

  TabStacks.toggle(stack);
  is(gBrowser.selectedTab, third, "Collapsing a stack keeps the selection");
  ok(TabStacks.isCollapsed(stack), "The stack is collapsed");
  TabStacks.toggle(stack);
  is(TabStacks.parentStack(nested), stack, "The nested stack is unchanged");
});

add_task(async function test_stack_data_lives_on_every_tab() {
  let first = BrowserTestUtils.addTab(gBrowser, "data:,stack-first");
  let second = BrowserTestUtils.addTab(gBrowser, "data:,stack-second");

  registerCleanupFunction(async () => {
    for (let tab of [second, first]) {
      if (!tab.closing && tab.isConnected) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  });

  let stack = TabStacks.createStack([first, second]);
  TabStacks.setStackName(stack, "Reading");
  for (let tab of [first, second]) {
    is(
      SessionStore.getCustomTabValue(tab, TabStacks.PATH_KEY),
      stack,
      "Every member saves which stack it is in"
    );
    is(
      JSON.parse(SessionStore.getCustomTabValue(tab, TabStacks.META_KEY))[stack]
        .name,
      "Reading",
      "Every member saves the stack's name"
    );
  }
});

add_task(async function test_legacy_stacks_are_migrated() {
  let holder = BrowserTestUtils.addTab(gBrowser, "data:,legacy-holder");
  let member = BrowserTestUtils.addTab(gBrowser, "data:,legacy-member");

  registerCleanupFunction(async () => {
    for (let tab of [member, holder]) {
      if (!tab.closing && tab.isConnected) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  });

  SessionStore.setCustomTabValue(holder, "tab-stack.id", "legacy");
  SessionStore.setCustomTabValue(holder, "tab-stack.name", "Old stack");
  SessionStore.setCustomTabValue(member, "tab-stack.id", "legacy-member");
  SessionStore.setCustomTabValue(member, "tab-stack.parent", "legacy");
  TabStacks.migrateLegacyStacks();

  is(TabStacks.stackOf(holder), "legacy", "The old holder joins its stack");
  is(TabStacks.stackOf(member), "legacy", "Its member joins the same stack");
  is(TabStacks.stackName("legacy"), "Old stack", "The name carries over");
  is(
    SessionStore.getCustomTabValue(member, "tab-stack.parent"),
    "",
    "The old data is removed"
  );
});
