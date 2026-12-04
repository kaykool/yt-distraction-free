const LEGACY_RULE_IDS = [1001, 1002, 1003];

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    const present = new Set(existing.map((r) => r.id));
    const removeRuleIds = LEGACY_RULE_IDS.filter((id) => present.has(id));
    if (removeRuleIds.length > 0) {
      await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    }
  } catch (_) {}
});
