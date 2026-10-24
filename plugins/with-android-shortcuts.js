/**
 * Static Android app shortcuts (long-press the app icon, or drag one to the home screen).
 * Each shortcut opens a dayflow:// link. Assistants such as Gemini or Bixby can then open
 * the app, and the user can pin these as one-tap entry points.
 *
 * Links only open screens. Text in a link only pre-fills the voice review screen
 * (see src/app/+native-intent.tsx); nothing is saved without the user confirming.
 */
const { AndroidConfig, withAndroidManifest, withDangerousMod, withStringsXml } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

// Material Symbols paths (Apache 2.0), drawn on a soft accent circle to match the app.
const SHORTCUTS = [
  { id: 'add', url: 'dayflow://event/new', short: 'Add event', long: 'Add an event',
    icon: 'M19,13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z' },
  { id: 'voice', url: 'dayflow://voice', short: 'Voice', long: 'Add by voice',
    icon: 'M12,14c1.66,0 2.99,-1.34 2.99,-3L15,5c0,-1.66 -1.34,-3 -3,-3S9,3.34 9,5v6c0,1.66 1.34,3 3,3zM17.3,11c0,3 -2.54,5.1 -5.3,5.1S6.7,14 6.7,11L5,11c0,3.41 2.72,6.23 6,6.72L11,21h2v-3.28c3.28,-0.48 6,-3.3 6,-6.72h-1.7z' },
  { id: 'today', url: 'dayflow://', short: 'Today', long: 'Today’s schedule',
    icon: 'M19,3h-1V1h-2v2H8V1H6v2H5c-1.11,0 -1.99,0.9 -1.99,2L3,19c0,1.1 0.89,2 2,2h14c1.1,0 2,-0.9 2,-2V5c0,-1.1 -0.9,-2 -2,-2zM19,19H5V8h14v11zM7,10h5v5H7z' },
];

const iconXml = (d) => `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="48dp" android:height="48dp" android:viewportWidth="48" android:viewportHeight="48">
  <path android:fillColor="#E7ECFF" android:pathData="M24,0a24,24 0,1 1,0 48a24,24 0,1 1,0 -48z"/>
  <group android:translateX="12" android:translateY="12">
    <path android:fillColor="#3B5BDB" android:pathData="${d}"/>
  </group>
</vector>
`;

const shortcutsXml = (pkg) => `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
${SHORTCUTS.map((s) => `  <shortcut
      android:shortcutId="${s.id}"
      android:enabled="true"
      android:icon="@drawable/shortcut_${s.id}"
      android:shortcutShortLabel="@string/shortcut_${s.id}_short"
      android:shortcutLongLabel="@string/shortcut_${s.id}_long">
    <intent
        android:action="android.intent.action.VIEW"
        android:targetPackage="${pkg}"
        android:targetClass="${pkg}.MainActivity"
        android:data="${s.url}" />
  </shortcut>`).join('\n')}
</shortcuts>
`;

module.exports = function withAndroidShortcuts(config) {
  config = withStringsXml(config, (c) => {
    for (const s of SHORTCUTS) {
      c.modResults = AndroidConfig.Strings.setStringItem(
        [
          { $: { name: `shortcut_${s.id}_short`, translatable: 'false' }, _: s.short },
          { $: { name: `shortcut_${s.id}_long`, translatable: 'false' }, _: s.long },
        ],
        c.modResults,
      );
    }
    return c;
  });

  config = withDangerousMod(config, ['android', (c) => {
    const res = path.join(c.modRequest.platformProjectRoot, 'app/src/main/res');
    fs.mkdirSync(path.join(res, 'xml'), { recursive: true });
    fs.mkdirSync(path.join(res, 'drawable'), { recursive: true });
    fs.writeFileSync(path.join(res, 'xml/shortcuts.xml'), shortcutsXml(c.android.package));
    for (const s of SHORTCUTS) fs.writeFileSync(path.join(res, `drawable/shortcut_${s.id}.xml`), iconXml(s.icon));
    return c;
  }]);

  return withAndroidManifest(config, (c) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(c.modResults);
    activity['meta-data'] = (activity['meta-data'] ?? []).filter((m) => m.$['android:name'] !== 'android.app.shortcuts');
    activity['meta-data'].push({ $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/shortcuts' } });
    return c;
  });
};
