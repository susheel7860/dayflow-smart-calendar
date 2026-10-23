import { useColorScheme } from 'react-native';

import { useApp } from '../state/app-store';

/** Design tokens. Colors were picked for WCAG AA text contrast on their surfaces. */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 8, md: 12, lg: 16, xl: 22, pill: 999 } as const;
export const type = {
  caption: { fontSize: 12, lineHeight: 16 },
  footnote: { fontSize: 13, lineHeight: 18 },
  callout: { fontSize: 15, lineHeight: 20 },
  body: { fontSize: 16, lineHeight: 22 },
  title3: { fontSize: 18, lineHeight: 24, fontWeight: '600' as const },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: '700' as const },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: '700' as const },
} as const;

const light = {
  bg: '#F6F6F3', surface: '#FFFFFF', surfaceAlt: '#EFEFEA', text: '#16181D', textMuted: '#5D6470', border: '#E3E3DD',
  accent: '#3B5BDB', accentSoft: '#E7ECFF', onAccent: '#FFFFFF',
  danger: '#C92A2A', dangerSoft: '#FFE9E9', warning: '#A65300', warningSoft: '#FFF1DC', success: '#2B8A3E', successSoft: '#E5F6E8',
  nowLine: '#E03131', shadow: '#1B1F2A',
};
export type Palette = typeof light;
const dark: Palette = {
  bg: '#0F1115', surface: '#171A20', surfaceAlt: '#1F232B', text: '#ECEEF2', textMuted: '#9AA1AD', border: '#2A2F38',
  accent: '#7C93F5', accentSoft: '#1F2747', onAccent: '#0F1115',
  danger: '#FF6B6B', dangerSoft: '#3A1D1F', warning: '#F2A54A', warningSoft: '#3A2A14', success: '#5FD07A', successSoft: '#183222',
  nowLine: '#FF6B6B', shadow: '#000000',
};

export function useTheme(): { c: Palette; dark: boolean } {
  const system = useColorScheme();
  const appearance = useApp((s) => s.prefs?.appearance ?? 'system');
  const isDark = appearance === 'dark' || (appearance === 'system' && system === 'dark');
  return { c: isDark ? dark : light, dark: isDark };
}

export const shadow = (c: Palette) => ({
  shadowColor: c.shadow, shadowOpacity: 0.06, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 2,
});
