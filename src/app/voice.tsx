import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { DateTime } from 'luxon';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import { sanitizeAssistantText } from '@/domain/assistant';
import { addMinutes, formatRange } from '@/domain/time';
import type { CalendarEvent, ConflictInfo, TimeRange } from '@/domain/types';
import { applyPatch, parseCommand, type ParsedCommand, type ParsedFields, type TargetQuery } from '@/domain/voice/parser';
import { buildDraft, matchTargets, rescheduleTimes } from '@/domain/voice/resolver';
import { EventForm } from '@/features/event-form';
import { ConflictPanel, EventCard } from '@/features/event-ui';
import { assistantNames } from '@/services/assistant-intents';
import { useSpeech } from '@/services/speech';
import { actions, useApp } from '@/state/app-store';
import { Banner, Button, Card, Chip, Field, Screen, Text } from '@/ui/components';
import { ask } from '@/ui/dialog';
import { radius, space, useTheme } from '@/ui/theme';

export default function VoiceAssistant() {
  const { c } = useTheme();
  const prefs = useApp((s) => s.prefs)!;
  // Text from Siri, Bixby, Gemini routines or another app (dayflow:// link). It is used only with
  // the user's permission, only pre-fills this screen, and every action still needs Confirm.
  const incoming = sanitizeAssistantText(useLocalSearchParams<{ text?: string }>().text);
  const access = prefs.assistantAccess;
  const parse = (t: string) => parseCommand(t, { now: new Date().toISOString(), zone: prefs.timeZone });
  const [typed, setTyped] = useState(incoming && access === 'allowed' ? incoming : '');
  const [cmd, setCmd] = useState<ParsedCommand | null>(() => (incoming && access === 'allowed' ? parse(incoming) : null));
  /** A request waiting for the user's permission. */
  const [pending, setPending] = useState<string | null>(incoming && access === 'ask' ? incoming : null);
  const [blocked, setBlocked] = useState(!!incoming && access === 'blocked');
  const [handled, setHandled] = useState(incoming);
  const accept = (t: string) => {
    setPending(null);
    setBlocked(false);
    setTyped(t);
    setCmd(parse(t));
  };
  if (incoming !== handled) {
    // A new request arrived while this screen was already open.
    setHandled(incoming);
    if (incoming) {
      if (access === 'allowed') accept(incoming);
      else if (access === 'ask') setPending(incoming);
      else setBlocked(true);
    }
  }

  async function decide(choice: 'always' | 'once' | 'never') {
    const t = pending;
    if (choice !== 'once') await actions.updatePrefs({ assistantAccess: choice === 'always' ? 'allowed' : 'blocked' });
    if (choice === 'never' || !t) {
      setPending(null);
      setBlocked(true);
    } else accept(t);
  }

  const interpret = (text: string) => {
    const t = text.trim();
    if (!t) return;
    setCmd(parse(t));
  };
  const speech = useSpeech(prefs.locale === 'hi' ? 'hi-IN' : 'en-US', interpret);

  const listening = speech.state === 'listening' || speech.state === 'starting';
  return (
    <Screen edges={['bottom']}>
      <View style={{ alignItems: 'center', gap: space.md, paddingVertical: space.lg }}>
        <Pressable onPress={listening ? speech.stop : speech.start} accessibilityRole="button" testID="mic"
          accessibilityLabel={listening ? 'Stop listening' : 'Start listening'} accessibilityHint="Speak a command like: schedule a review tomorrow at 3 PM"
          style={({ pressed }) => ({ width: 96, height: 96, borderRadius: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: listening ? c.danger : c.accent, opacity: pressed ? 0.85 : 1, transform: [{ scale: listening ? 1.06 : 1 }] })}>
          <Ionicons name={listening ? 'stop' : 'mic'} size={40} color={c.onAccent} />
        </Pressable>
        <Text variant="callout" muted accessibilityLiveRegion="polite" style={{ alignSelf: 'stretch', textAlign: 'center' }}>
          {speech.state === 'starting' ? 'Getting ready…' : listening ? 'Listening… tap to stop' : 'Tap and speak'}
        </Text>
        {speech.transcript ? (
          <Card style={{ alignSelf: 'stretch' }}><Text accessibilityLiveRegion="polite">“{speech.transcript}”</Text></Card>
        ) : null}
      </View>

      {speech.error ? <Banner tone="warning" title={speech.error} /> : null}
      {pending ? <PermissionRequest text={pending} onDecide={decide} /> : null}
      {blocked ? (
        <Banner tone="warning" title="A request from another app was blocked" message="You chose not to let assistants and other apps send requests."
          action={{ label: 'Change', onPress: () => router.push('/assistants') }} />
      ) : null}
      {incoming && cmd && typed === incoming ? (
        <Banner tone="info" title="Request from outside DayFlow" message="Review it below. Nothing changes until you confirm." />
      ) : null}

      <View style={{ gap: space.sm }}>
        <Field label="Or type a command" value={typed} onChangeText={setTyped} placeholder="e.g. Move my project meeting to 4 PM" returnKeyType="go" onSubmitEditing={() => interpret(typed)} testID="voice-input" />
        <Button kind="secondary" title="Interpret" onPress={() => interpret(typed)} disabled={!typed.trim()} testID="interpret" />
      </View>

      {cmd ? <CommandResult key={cmd.transcript + JSON.stringify(cmd)} cmd={cmd} setCmd={setCmd} onDone={() => { setCmd(null); setTyped(''); speech.reset(); }} /> : (
        <Card style={{ gap: 4 }}>
          <Text variant="footnote" muted>Try:</Text>
          {['Schedule a project review tomorrow from 3 to 4 PM', 'Schedule gym every Monday, Wednesday and Friday at 7 AM', 'What events do I have tomorrow?', 'Mark my workout as completed', 'Cancel my 2 PM appointment'].map((t) => (
            <Pressable key={t} onPress={() => { setTyped(t); interpret(t); }} accessibilityRole="button" style={{ paddingVertical: 6 }}>
              <Text variant="footnote" color={c.accent}>“{t}”</Text>
            </Pressable>
          ))}
        </Card>
      )}
      <Text variant="caption" muted>
        Speech is converted to text by your phone’s speech service (on-device when supported). Audio is not saved by DayFlow.
      </Text>
    </Screen>
  );
}

/** Asks once whether assistants (Siri, Bixby, Gemini…) and other apps may pre-fill requests. */
function PermissionRequest({ text, onDecide }: { text: string; onDecide: (c: 'always' | 'once' | 'never') => void }) {
  const { c } = useTheme();
  return (
    <Card style={{ gap: space.md, borderColor: c.accent }}>
      <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
        <Ionicons name="shield-checkmark" size={22} color={c.accent} />
        <Text variant="title3" accessibilityRole="header" style={{ flex: 1 }}>Allow requests from assistants?</Text>
      </View>
      <Text variant="footnote" muted>
        A request came from outside DayFlow, for example from {assistantNames().replace(/ and /, ' or ')}. If you allow requests like this, they only fill in details for you to review. Nothing is saved, moved or deleted without your tap.
      </Text>
      <View style={{ backgroundColor: c.surfaceAlt, borderRadius: radius.md, padding: space.md }}>
        <Text variant="callout" selectable>“{text}”</Text>
      </View>
      <Button title="Allow" icon="checkmark" onPress={() => onDecide('always')} testID="assistant-allow" />
      <Button kind="secondary" title="Only this time" onPress={() => onDecide('once')} testID="assistant-once" />
      <Button kind="ghost" title="Don’t allow" onPress={() => onDecide('never')} testID="assistant-deny" />
      <Text variant="caption" muted>You can change this any time in Settings → Assistants & shortcuts.</Text>
    </Card>
  );
}

function CommandResult({ cmd, setCmd, onDone }: { cmd: ParsedCommand; setCmd: (c: ParsedCommand) => void; onDone: () => void }) {
  const prefs = useApp((s) => s.prefs)!;
  const zone = prefs.timeZone;
  const blocking = cmd.issues.filter((i) => i.kind !== 'title' || cmd.intent === 'create');

  const patch = (p: Partial<ParsedFields>) => {
    if (cmd.intent === 'create' || cmd.intent === 'reschedule') {
      const next = applyPatch(cmd, p);
      // Re-derive which questions remain after the answer.
      setCmd({ ...next, issues: next.issues.filter((i) => !(i.options ?? []).some((o) => JSON.stringify(o.patch) === JSON.stringify(p))) } as ParsedCommand);
    } else if (p.date) {
      setCmd({ ...cmd, issues: [], ...('target' in cmd ? { target: { ...cmd.target, date: p.date } } : {}) } as ParsedCommand);
    }
  };

  const questions = blocking.length ? (
    <Card style={{ gap: space.sm }}>
      {blocking.map((i, idx) => (
        <View key={idx} style={{ gap: space.sm }}>
          <Text variant="callout" style={{ fontWeight: '600' }}>{i.question}</Text>
          {i.options?.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
              {i.options.map((o) => <Chip key={o.label} label={o.label} onPress={() => patch(o.patch)} />)}
            </View>
          ) : null}
        </View>
      ))}
    </Card>
  ) : null;

  if (cmd.intent === 'unknown') return <Banner tone="info" title={cmd.issues[0]?.question ?? 'Sorry, I did not understand.'} />;

  if (cmd.intent === 'create') {
    const draft = buildDraft(cmd.fields, { zone, now: new Date().toISOString(), defaultDurationMinutes: prefs.defaultDurationMinutes, defaultReminders: prefs.defaultReminders });
    const answerable = cmd.issues.filter((i) => i.options?.length);
    if (!draft || answerable.length) {
      // Missing details with no quick answer (e.g. no time): continue in the editable form, never guess.
      const partial = !answerable.length && cmd.fields.title !== undefined;
      return (
        <View style={{ gap: space.md }}>
          {questions}
          {partial ? (
            <>
              <Text variant="footnote" muted>Fill in the missing details:</Text>
              <EventForm submitLabel="Confirm & add" onSaved={(e) => { onDone(); router.replace({ pathname: '/event/[id]', params: { id: e.id } }); }}
                initial={{ title: cmd.fields.title ?? '', startAt: defaultStart(cmd.fields, zone), endAt: addMinutes(defaultStart(cmd.fields, zone), cmd.fields.durationMinutes ?? prefs.defaultDurationMinutes), timeZone: zone, priority: 'medium', reminders: prefs.defaultReminders, recurrence: cmd.fields.recurrence ?? null, source: 'voice' }} />
            </>
          ) : null}
        </View>
      );
    }
    return (
      <View style={{ gap: space.md }}>
        <Text variant="callout" style={{ fontWeight: '600' }}>Check the details, then confirm</Text>
        <EventForm initial={draft} submitLabel="Confirm & add" onSaved={(e) => { onDone(); router.replace({ pathname: '/event/[id]', params: { id: e.id } }); }} />
      </View>
    );
  }

  if (cmd.intent === 'query') return <QueryResult range={cmd.range} />;
  if (questions && cmd.issues.some((i) => i.options?.length)) return questions;
  return <TargetAction cmd={cmd} onDone={onDone} questions={questions} />;
}

function defaultStart(f: ParsedFields, zone: string) {
  const base = f.date ? DateTime.fromISO(f.date, { zone }).set({ hour: 9 }) : DateTime.now().setZone(zone).plus({ hours: 1 }).startOf('hour');
  const s = f.start?.meridiemKnown ? base.set({ hour: f.start.hour, minute: f.start.minute }) : base;
  return s.toUTC().toISO()!;
}

function QueryResult({ range }: { range: { from: string; to: string; label: string } }) {
  const services = useApp((s) => s.services)!;
  const zone = useApp((s) => s.prefs!.timeZone);
  const categories = useApp((s) => s.categories);
  const [events, setEvents] = useState<CalendarEvent[] | null>(null);
  useEffect(() => {
    services.events.listRange({ start: range.from, end: range.to }).then(setEvents);
  }, [services, range.from, range.to]);
  if (!events) return null;
  return (
    <View style={{ gap: space.sm }}>
      <Text variant="callout" style={{ fontWeight: '600' }} accessibilityLiveRegion="polite">
        {events.length ? `You have ${events.length} event${events.length > 1 ? 's' : ''} ${range.label}.` : `Nothing planned ${range.label}.`}
      </Text>
      {events.map((e) => <EventCard key={e.id} event={e} zone={zone} categories={categories} onPress={() => router.push({ pathname: '/event/[id]', params: { id: e.id } })} />)}
    </View>
  );
}

type TargetCmd = Extract<ParsedCommand, { target: TargetQuery }>;

function TargetAction({ cmd, onDone, questions }: { cmd: TargetCmd; onDone: () => void; questions: React.ReactNode }) {
  const { c } = useTheme();
  const services = useApp((s) => s.services)!;
  const zone = useApp((s) => s.prefs!.timeZone);
  const categories = useApp((s) => s.categories);
  const [candidates, setCandidates] = useState<CalendarEvent[] | null>(null);
  const [chosen, setChosen] = useState<CalendarEvent | null>(null);
  const [result, setResult] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [conflict, setConflict] = useState<{ conflicts: ConflictInfo[]; suggestions: TimeRange[]; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const now = new Date().toISOString();
    // Completion looks back a week and up to the end of today; move/cancel look ahead two months.
    const endOfToday = DateTime.now().setZone(zone).endOf('day').toUTC().toISO()!;
    const range = cmd.intent === 'complete' ? { start: addMinutes(now, -7 * 1440), end: endOfToday } : { start: addMinutes(now, -1440), end: addMinutes(now, 60 * 1440) };
    const statuses: CalendarEvent['status'][] = cmd.intent === 'complete' ? ['planned', 'in_progress', 'missed'] : ['planned', 'in_progress'];
    services.events.listRange(range).then((events) => {
      const m = matchTargets(cmd.target, events, { zone, now, statuses }).map((x) => x.event);
      setCandidates(m);
      if (m.length === 1) setChosen(m[0]);
    });
  }, [services, cmd, zone]);

  const plan = useMemo(() => (chosen && cmd.intent === 'reschedule' ? rescheduleTimes(chosen, cmd.fields, zone) : null), [chosen, cmd, zone]);

  async function confirm(slot?: TimeRange) {
    if (!chosen) return;
    const target = cmd.intent === 'reschedule' ? slot ?? (plan ? { start: plan.startAt, end: plan.endAt } : null) : null;
    if (target && Date.parse(target.start) < Date.now() - 60_000) {
      const ok = await new Promise<boolean>((resolve) =>
        ask('This time has already passed', `${formatRange(target.start, target.end, zone)} is in the past. Move it there anyway?`, [
          { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Move anyway', onPress: () => resolve(true) },
        ]));
      if (!ok) return;
    }
    setBusy(true);
    setConflict(null);
    try {
      const r = cmd.intent === 'complete' ? await actions.complete(chosen.id)
        : cmd.intent === 'cancel' ? await actions.setStatus(chosen.id, 'cancelled')
        : await actions.update(chosen.id, slot ? { startAt: slot.start, endAt: slot.end } : plan!, 'occurrence', chosen.version);
      if (r.ok) setResult({ tone: 'success', text: cmd.intent === 'complete' ? `Marked “${chosen.title}” as completed.` : cmd.intent === 'cancel' ? `Cancelled “${chosen.title}”.` : `Moved “${chosen.title}” to ${formatRange(r.value.startAt, r.value.endAt, zone)}.` });
      else if (r.code === 'EVENT_CONFLICT') setConflict({ conflicts: r.conflicts ?? [], suggestions: r.suggestions ?? [], message: r.message });
      else setResult({ tone: 'danger', text: r.message });
    } finally {
      setBusy(false);
    }
  }

  if (result) return (
    <View style={{ gap: space.md }}>
      <Banner tone={result.tone} title={result.text} />
      <Button kind="secondary" title="Another command" onPress={onDone} />
    </View>
  );
  if (questions) return <>{questions}</>;
  if (!candidates) return null;
  if (!candidates.length) return <Banner tone="warning" title="I couldn’t find a matching event." message="Try including the event name or time, or open it from the calendar." />;

  if (!chosen) return (
    <View style={{ gap: space.sm }}>
      <Text variant="callout" style={{ fontWeight: '600' }}>Which one did you mean?</Text>
      {candidates.map((e) => <EventCard key={e.id} event={e} zone={zone} categories={categories} onPress={() => setChosen(e)} />)}
    </View>
  );

  const verb = cmd.intent === 'complete' ? 'Mark as completed' : cmd.intent === 'cancel' ? 'Cancel event' : 'Move event';
  return (
    <View style={{ gap: space.md }}>
      <EventCard event={chosen} zone={zone} categories={categories} />
      {cmd.intent === 'reschedule' ? (
        plan ? <Text>New time: <Text style={{ fontWeight: '600' }}>{formatRange(plan.startAt, plan.endAt, zone)}</Text></Text>
          : <Banner tone="warning" title="When should it move to?" message="Say or type a new time, e.g. “move it to 4 PM”." />
      ) : null}
      {cmd.intent === 'cancel' ? <Text variant="footnote" color={c.danger}>This will cancel the event. You can restore it later from its details.</Text> : null}
      {conflict ? <ConflictPanel {...conflict} zone={zone} onPick={(s) => confirm(s)} /> : null}
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        {candidates.length > 1 ? <Button kind="ghost" title="Pick another" onPress={() => setChosen(null)} style={{ flex: 1 }} /> : null}
        <Button title={verb} kind={cmd.intent === 'cancel' ? 'danger' : 'primary'} onPress={() => confirm()} loading={busy}
          disabled={cmd.intent === 'reschedule' && !plan} style={{ flex: 1, borderRadius: radius.md }} testID="voice-confirm" />
      </View>
    </View>
  );
}
