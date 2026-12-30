# Husalf

A cleaning checklist for two roommates, as an iPhone home screen app. Each person
has two weekends in a row: kitchen focus first, then bathroom focus.

- `app/` is the app, hosted on GitHub Pages. The cleaning list is in `app/tasks.js`.
- `worker/` is the Cloudflare worker that stores the plan and sends notifications.
- A push to `main` tests and deploys both.

## One-time setup

1. **Cloudflare account ID.** Sign in at <https://dash.cloudflare.com> and open
   *Workers & Pages*. The first visit creates your free `workers.dev` address, which
   is needed. Copy the *Account ID* shown on that page.
2. **Cloudflare API token.** Go to <https://dash.cloudflare.com/profile/api-tokens>,
   choose *Create Token*, and use the template *Edit Cloudflare Workers*. Limit it to
   your own account and copy the token. It is shown only once.
3. **GitHub secrets.** In the repository, open *Settings > Secrets and variables >
   Actions* and add two repository secrets: `CLOUDFLARE_ACCOUNT_ID` and
   `CLOUDFLARE_API_TOKEN`. Never put them in a file or a chat.
4. **GitHub Pages.** Under *Settings > Pages*, set *Source* to *GitHub Actions*.
5. Push to `main`, or run the *Deploy* workflow from the *Actions* tab.

There is no database to create and no notification keys to make. The worker does
both on first use.

## On the phones (iOS 16.4 or newer)

1. Open <https://bjarkelund.github.io/Husalf/> in Safari, tap Share, then
   *Føj til hjemmeskærm*. Open the app from the home screen.
2. The first person creates the plan, turns on notifications and makes a code.
3. The other person installs the app the same way and enters the code.

## Rules

- **Udskyd:** nobody cleans that weekend and all later turns move one week. No effect on the balance.
- **Giv / tag / byt:** takes effect at once and the other person is notified. The one who did it can undo it.
- **Missed:** logged on Monday. Ticking the rest later marks it as completed, late.
- **Balance:** weekends you completed minus weekends that were yours in the normal rotation.
- **Reminders:** Monday, Friday, Saturday and Sunday, only to the person whose weekend it is, until it is done.

## Local development

```
npm install
npm test
npm run dev:worker
npm run dev:app
```

The last two run side by side; the app is then at <http://localhost:8080/Husalf/>.
