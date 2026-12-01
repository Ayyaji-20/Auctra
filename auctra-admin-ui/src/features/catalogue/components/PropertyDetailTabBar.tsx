"use client";

import {
  RecordDetailTabs,
  type RecordDetailTab,
} from "@/features/catalogue/components/RecordDetailTabs";
import {
  PROPERTY_DETAIL_TABS,
  type PropertyDetailTab,
  type PropertyDetailTabCounts,
} from "@/features/catalogue/lib/property-detail-tabs";

type PropertyDetailTabBarProps = {
  active: PropertyDetailTab;
  onChange: (tab: PropertyDetailTab) => void;
  counts: PropertyDetailTabCounts;
  visibleTabs?: PropertyDetailTab[];
  includeActivity?: boolean;
  activityCount?: number;
};

export function PropertyDetailTabBar({
  active,
  onChange,
  counts,
  visibleTabs,
  includeActivity = false,
  activityCount = 0,
}: PropertyDetailTabBarProps) {
  const tabs: RecordDetailTab<PropertyDetailTab>[] =
    PROPERTY_DETAIL_TABS.filter(
      (tab) => !visibleTabs || visibleTabs.includes(tab.id),
    ).map((tab) => ({
      id: tab.id,
      label: tab.label,
      count: tab.countKey ? counts[tab.countKey] : undefined,
    }));
  if (includeActivity)
    tabs.push({
      id: "activity",
      label: "Activity",
      count: activityCount,
      countBadge: true,
    });
  return <RecordDetailTabs active={active} onChange={onChange} tabs={tabs} />;
}
