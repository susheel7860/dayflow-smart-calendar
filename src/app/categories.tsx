import { useState } from 'react';
import { Pressable, View } from 'react-native';

import type { Category } from '@/domain/types';
import { actions, useApp } from '@/state/app-store';
import { Button, Card, Field, IconButton, Screen, Text } from '@/ui/components';
import { radius, space, useTheme } from '@/ui/theme';
import { ask } from '@/ui/dialog';

const PALETTE = ['#4C6EF5', '#AE3EC9', '#2F9E44', '#F08C00', '#0C8599', '#E03131', '#D6336C', '#5C940D', '#1971C2', '#868E96'];

export default function Categories() {
  const categories = useApp((s) => s.categories);
  const [editing, setEditing] = useState<Partial<Category> | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!editing?.name?.trim()) return setError('Enter a name');
    try {
      await actions.saveCategory({ ...editing, name: editing.name, color: editing.color ?? PALETTE[0] });
      setEditing(null);
      setError(null);
    } catch (e) {
      setError(/UNIQUE/i.test(String(e)) ? 'A category with that name exists' : (e as Error).message);
    }
  }

  return (
    <Screen edges={[]}>
      {categories.map((c) => (
        <Card key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm }}>
          <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: c.color }} />
          <Text style={{ flex: 1 }}>{c.name}</Text>
          <IconButton icon="create-outline" label={`Edit ${c.name}`} onPress={() => setEditing(c)} />
          <IconButton icon="trash-outline" label={`Delete ${c.name}`} onPress={() => ask(`Delete “${c.name}”?`, 'Events in this category keep their details but lose the category.', [
            { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => actions.deleteCategory(c.id) },
          ])} />
        </Card>
      ))}
      {editing ? (
        <Card style={{ gap: space.md }}>
          <Field label="Name" value={editing.name ?? ''} onChangeText={(name) => setEditing({ ...editing, name })} maxLength={40} error={error ?? undefined} autoFocus />
          <ColorPicker value={editing.color ?? PALETTE[0]} onChange={(color) => setEditing({ ...editing, color })} />
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            <Button kind="ghost" title="Cancel" onPress={() => setEditing(null)} style={{ flex: 1 }} />
            <Button title="Save" onPress={save} style={{ flex: 1 }} />
          </View>
        </Card>
      ) : <Button kind="secondary" icon="add" title="New category" onPress={() => setEditing({ color: PALETTE[5] })} />}
    </Screen>
  );
}

function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }} accessibilityLabel="Color">
      {PALETTE.map((p) => (
        <Pressable key={p} onPress={() => onChange(p)} accessibilityRole="button" accessibilityState={{ selected: value === p }} accessibilityLabel={`Color ${p}`}
          style={{ width: 36, height: 36, borderRadius: radius.pill, backgroundColor: p, borderWidth: value === p ? 3 : 0, borderColor: c.text }} />
      ))}
    </View>
  );
}
