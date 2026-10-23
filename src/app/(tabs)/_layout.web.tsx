import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router/js-tabs';

import { useTheme } from '@/ui/theme';

/** Browser preview: a regular bottom tab bar (native tabs render as a floating top bar on web). */
export default function TabsLayoutWeb() {
  const { c } = useTheme();
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: c.accent, tabBarInactiveTintColor: c.textMuted, tabBarStyle: { backgroundColor: c.surface, borderTopColor: c.border, height: 70, paddingBottom: 12, paddingTop: 6 } }}>
      <Tabs.Screen name="index" options={{ title: 'Today', tabBarIcon: (p) => <TabIcon name="sunny-outline" {...p} /> }} />
      <Tabs.Screen name="calendar" options={{ title: 'Calendar', tabBarIcon: (p) => <TabIcon name="calendar-outline" {...p} /> }} />
      <Tabs.Screen name="history" options={{ title: 'Done', tabBarIcon: (p) => <TabIcon name="checkmark-done-outline" {...p} /> }} />
      <Tabs.Screen name="insights" options={{ title: 'Insights', tabBarIcon: (p) => <TabIcon name="bar-chart-outline" {...p} /> }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarIcon: (p) => <TabIcon name="settings-outline" {...p} /> }} />
    </Tabs>
  );
}

type IconName = React.ComponentProps<typeof Ionicons>['name'];

function TabIcon({ name, color, size }: { name: IconName; color: unknown; size: number }) {
  return <Ionicons name={name} color={String(color)} size={size} />;
}
