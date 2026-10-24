import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import type { ComponentProps, ReactNode } from 'react';
import {
  ActivityIndicator, Platform, Pressable, ScrollView, Switch, Text as RNText, TextInput, View, type StyleProp, type TextInputProps,
  type TextStyle, type ViewStyle,
} from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';

import { radius, shadow, space, type, useTheme } from './theme';

export type IconName = ComponentProps<typeof Ionicons>['name'];

export function Text({ variant = 'body', muted, color, style, children, ...rest }: {
  variant?: keyof typeof type; muted?: boolean; color?: string; style?: StyleProp<TextStyle>; children: ReactNode;
} & Omit<ComponentProps<typeof RNText>, 'style'>) {
  const { c } = useTheme();
  return (
    // 'simple' line breaking: Android's default ('highQuality') can measure a line slightly too
    // narrow and push the last word out of view (e.g. "Tap and speak" rendered as "Tap and").
    <RNText maxFontSizeMultiplier={1.8} textBreakStrategy="simple" style={[type[variant], { color: color ?? (muted ? c.textMuted : c.text) }, style]} {...rest}>
      {children}
    </RNText>
  );
}

export function Screen({ children, scroll = true, edges = ['top'], padded = true }: { children: ReactNode; scroll?: boolean; edges?: Edge[]; padded?: boolean }) {
  const { c } = useTheme();
  const inner = { padding: padded ? space.lg : 0, paddingBottom: space.xxl * 2, gap: space.lg };
  return (
    <SafeAreaView edges={edges} style={{ flex: 1, backgroundColor: c.bg }}>
      {scroll ? <ScrollView contentContainerStyle={inner} keyboardShouldPersistTaps="handled">{children}</ScrollView> : <View style={[{ flex: 1 }, inner]}>{children}</View>}
    </SafeAreaView>
  );
}

export function Card({ children, style, onPress, accessibilityLabel }: { children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; accessibilityLabel?: string }) {
  const { c } = useTheme();
  const base = [{ backgroundColor: c.surface, borderRadius: radius.lg, padding: space.lg, borderWidth: 1, borderColor: c.border, ...shadow(c) }, style];
  if (!onPress) return <View style={base}>{children}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [base, pressed && { opacity: 0.85, transform: [{ scale: 0.995 }] }]}>
      {children}
    </Pressable>
  );
}

type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({ title, onPress, kind = 'primary', icon, loading, disabled, style, accessibilityHint, testID }: {
  title: string; onPress: () => void; kind?: ButtonKind; icon?: IconName; loading?: boolean; disabled?: boolean;
  style?: StyleProp<ViewStyle>; accessibilityHint?: string; testID?: string;
}) {
  const { c } = useTheme();
  const bg = { primary: c.accent, secondary: c.accentSoft, ghost: 'transparent', danger: c.dangerSoft }[kind];
  const fg = { primary: c.onAccent, secondary: c.accent, ghost: c.accent, danger: c.danger }[kind];
  const off = disabled || loading;
  return (
    <Pressable
      testID={testID}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => undefined);
        onPress();
      }}
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      style={({ pressed }) => [{
        minHeight: 48, borderRadius: radius.md, paddingHorizontal: space.lg, backgroundColor: bg, flexDirection: 'row',
        alignItems: 'center', justifyContent: 'center', gap: space.sm, opacity: off ? 0.5 : pressed ? 0.8 : 1,
      }, style]}>
      {loading ? <ActivityIndicator color={fg} /> : icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
      <Text variant="callout" color={fg} style={{ fontWeight: '600' }}>{title}</Text>
    </Pressable>
  );
}

export function IconButton({ icon, label, onPress, color, size = 22, filled, testID }: { icon: IconName; label: string; onPress: () => void; color?: string; size?: number; filled?: boolean; testID?: string }) {
  const { c } = useTheme();
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={8}
      style={({ pressed }) => [{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: filled ? c.accentSoft : 'transparent', opacity: pressed ? 0.6 : 1 }]}>
      <Ionicons name={icon} size={size} color={color ?? c.text} />
    </Pressable>
  );
}

export function Chip({ label, selected, onPress, color, icon }: { label: string; selected?: boolean; onPress?: () => void; color?: string; icon?: IconName }) {
  const { c } = useTheme();
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : 'text'} accessibilityState={{ selected: !!selected }} accessibilityLabel={label}
      style={{ minHeight: 36, paddingHorizontal: space.md, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', gap: 6,
        backgroundColor: selected ? c.accent : c.surfaceAlt, borderWidth: 1, borderColor: selected ? c.accent : c.border }}>
      {color ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} /> : null}
      {icon ? <Ionicons name={icon} size={14} color={selected ? c.onAccent : c.textMuted} /> : null}
      <Text variant="footnote" color={selected ? c.onAccent : c.text}>{label}</Text>
    </Pressable>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  const { c } = useTheme();
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={{ flexDirection: 'row', backgroundColor: c.surfaceAlt, borderRadius: radius.md, padding: 3 }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable key={o.value} onPress={() => onChange(o.value)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={o.label}
            style={{ flex: 1, minHeight: 36, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? c.surface : 'transparent' }}>
            <Text variant="footnote" style={{ fontWeight: on ? '600' : '400' }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Field({ label, error, hint, ...input }: TextInputProps & { label: string; error?: string; hint?: string }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text variant="footnote" muted>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={error ?? hint}
        placeholderTextColor={c.textMuted}
        maxFontSizeMultiplier={1.8}
        {...input}
        style={[{ minHeight: 48, borderRadius: radius.md, borderWidth: 1, borderColor: error ? c.danger : c.border, backgroundColor: c.surface,
          paddingHorizontal: space.md, paddingVertical: space.sm, color: c.text, ...type.body }, input.multiline && { minHeight: 88, textAlignVertical: 'top' }, input.style]}
      />
      {error ? <Text variant="caption" color={c.danger} accessibilityLiveRegion="polite">{error}</Text> : hint ? <Text variant="caption" muted>{hint}</Text> : null}
    </View>
  );
}

export function Banner({ tone = 'info', icon, title, message, action }: { tone?: 'info' | 'warning' | 'danger' | 'success'; icon?: IconName; title: string; message?: string; action?: { label: string; onPress: () => void } }) {
  const { c } = useTheme();
  const bg = { info: c.accentSoft, warning: c.warningSoft, danger: c.dangerSoft, success: c.successSoft }[tone];
  const fg = { info: c.accent, warning: c.warning, danger: c.danger, success: c.success }[tone];
  return (
    <View accessibilityRole="alert" style={{ backgroundColor: bg, borderRadius: radius.md, padding: space.md, flexDirection: 'row', gap: space.md, alignItems: 'flex-start' }}>
      <Ionicons name={icon ?? (tone === 'success' ? 'checkmark-circle' : tone === 'info' ? 'information-circle' : 'alert-circle')} size={20} color={fg} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="callout" style={{ fontWeight: '600' }}>{title}</Text>
        {message ? <Text variant="footnote" muted>{message}</Text> : null}
        {action ? (
          <Pressable onPress={action.onPress} accessibilityRole="button" style={{ paddingVertical: 6, alignSelf: 'flex-start' }}>
            <Text variant="footnote" color={fg} style={{ fontWeight: '600' }}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function EmptyState({ icon, title, message, action }: { icon: IconName; title: string; message?: string; action?: { label: string; onPress: () => void } }) {
  const { c } = useTheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: space.xxl, gap: space.sm }}>
      <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={icon} size={26} color={c.accent} />
      </View>
      <Text variant="title3" style={{ textAlign: 'center' }}>{title}</Text>
      {message ? <Text variant="callout" muted style={{ textAlign: 'center', maxWidth: 300 }}>{message}</Text> : null}
      {action ? <Button kind="secondary" title={action.label} onPress={action.onPress} style={{ marginTop: space.sm }} /> : null}
    </View>
  );
}

export function SectionHeader({ title, action }: { title: string; action?: { label: string; onPress: () => void } }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Text variant="title3" accessibilityRole="header">{title}</Text>
      {action ? (
        <Pressable onPress={action.onPress} accessibilityRole="button" hitSlop={10}>
          <Text variant="footnote" color={c.accent} style={{ fontWeight: '600' }}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function ListRow({ icon, title, subtitle, value, onPress, right, danger }: { icon?: IconName; title: string; subtitle?: string; value?: string; onPress?: () => void; right?: ReactNode; danger?: boolean }) {
  const { c } = useTheme();
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={[title, value, subtitle].filter(Boolean).join(', ')}
      style={({ pressed }) => ({ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, opacity: pressed ? 0.6 : 1 })}>
      {icon ? <Ionicons name={icon} size={20} color={danger ? c.danger : c.textMuted} /> : null}
      <View style={{ flex: 1 }}>
        <Text color={danger ? c.danger : undefined}>{title}</Text>
        {subtitle ? <Text variant="footnote" muted>{subtitle}</Text> : null}
      </View>
      {value ? <Text variant="callout" muted>{value}</Text> : null}
      {right}
      {onPress && !right ? <Ionicons name="chevron-forward" size={16} color={c.textMuted} /> : null}
    </Pressable>
  );
}

export function ToggleRow({ title, subtitle, value, onChange }: { title: string; subtitle?: string; value: boolean; onChange: (v: boolean) => void }) {
  const { c } = useTheme();
  return (
    <ListRow title={title} subtitle={subtitle} right={<Switch value={value} onValueChange={onChange} accessibilityLabel={title} trackColor={{ true: c.accent, false: c.border }} thumbColor={Platform.OS === 'android' ? '#FFFFFF' : undefined} />} />
  );
}

export function Divider() {
  const { c } = useTheme();
  return <View style={{ height: 1, backgroundColor: c.border }} />;
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  const { c } = useTheme();
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: pct }}
      style={{ height: 8, borderRadius: 4, backgroundColor: c.surfaceAlt, overflow: 'hidden' }}>
      <View style={{ width: `${pct}%`, height: '100%', backgroundColor: c.success, borderRadius: 4 }} />
    </View>
  );
}

export function Loading() {
  const { c } = useTheme();
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.bg }}><ActivityIndicator color={c.accent} /></View>;
}
