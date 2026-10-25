# DayFlow public pages

Three static pages that Google Play and Google OAuth need at public URLs:

| Page | Used for |
| --- | --- |
| `index.html` | App home page (Google OAuth consent screen, optional Play "Website") |
| `privacy.html` | Play listing privacy policy, `EXPO_PUBLIC_PRIVACY_POLICY_URL`, OAuth consent screen |
| `delete-account.html` | Play Console → App content → Data deletion |

## Before publishing

Replace the placeholders in all three pages:

- `[DEVELOPER NAME]`: your name or business name, exactly as on your Play developer account.
- `[CONTACT EMAIL]`: the support email you will answer.

```bash
grep -n "\[DEVELOPER NAME\]\|\[CONTACT EMAIL\]" site/*.html   # should print nothing when done
```

If the build has no Sentry DSN, delete the "Crash reports" item from `privacy.html` (and change "The only data we can receive is anonymous crash reports" to "We receive no data at all") and the crash line from `delete-account.html`. Have the policy reviewed for your country if you can.

## Hosting (free)

Any static host works. Two simple options:

- **Netlify Drop:** go to <https://app.netlify.com/drop>, drag the `site` folder in, then rename the site (for example `dayflow-app.netlify.app`).
- **Cloudflare Pages:** Workers & Pages → Create → Pages → Upload assets → choose the `site` folder.

GitHub Pages works too, but only from a public repository on a free plan. This repo is private, so copy `site/` into a separate public repo first.

After hosting, put the URLs in `.env` / EAS (`EXPO_PUBLIC_PRIVACY_POLICY_URL`) and in Play Console.
