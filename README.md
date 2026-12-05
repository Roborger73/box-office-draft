# Box Office Draft

Fantasy box office leagues. Each player drafts films from the year's release calendar. Whoever's films earn the most at the domestic box office by January 15 of the following year wins.

- **Many leagues, one site.** Anyone can start a league and send an invite link. People sign in with Google and can belong to several leagues.
- **Live draft room.** Snake, paired (1-8, 8-1, 8-1, 1-8, …) or any custom round order, an "on the clock" banner and a board that fills in live on everyone's phone. Players can only pick on their own turn; commissioners can pick for anyone.
- **Automatic grosses.** Every morning a GitHub Action reads the same Box Office Mojo table the league sheet used to pull with `IMPORTHTML`, and every league's standings update. Each season is frozen on its January 15 final tally date.
- **Free to run.** GitHub Pages hosts the site and Firebase stores leagues and picks, both on free plans.

The 2026 release calendar is included. A finished season can be imported from a season file kept on your own computer.

---

## Setup (about 30 minutes, once)

### 1. Create the Firebase project

1. Go to <https://console.firebase.google.com> and click **Create a project**. Any name works, such as `box-office-draft`. You can turn off Google Analytics.
2. **Turn on Google sign-in.** In the left menu open **Build → Authentication**, click **Get started**, choose **Google**, switch it on, pick a support email and click **Save**.
3. **Create the database.** Open **Build → Firestore Database**, click **Create database**, choose a location near you (such as `nam5 (United States)`), and start in **production mode**.
4. **Add the security rules.** In Firestore, open the **Rules** tab. Replace everything there with the contents of [`firestore.rules`](firestore.rules) from this repository, then click **Publish**.
5. **Get the web settings.** Open **Project settings** (the gear icon) → **General**. Under **Your apps**, click the **`</>`** (web) icon, give it a nickname, and skip Firebase Hosting. Firebase shows a `firebaseConfig` block.
6. Open [`js/config.js`](js/config.js) in this repository (on GitHub, click the pencil icon to edit). Replace each `PASTE_…` value with the matching value from that block, then commit.

These settings are safe to keep in a public repository. The security rules are what protect the data.

### 2. Turn on GitHub Pages

1. In this repository, open **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**, the branch to **main** and the folder to **/ (root)**, then click **Save**.
3. After a minute, the page shows your site's address: `https://roborger73.github.io/box-office-draft/`.

### 3. Let the site sign people in

Back in Firebase, open **Authentication → Settings → Authorized domains**, click **Add domain**, and add `roborger73.github.io`.

### 4. Make yourself the site admin

The site admin manages the shared film catalog (each year's release calendar) for every league.

1. Open your site and click **Sign in with Google**.
2. In Firebase, open **Authentication → Users** and copy your **User UID**.
3. Open **Firestore Database → Data**, click **Start collection**, name it `admins`, and use your UID as the **Document ID**. Add any field, such as `name` = your name, then click **Save**.
4. Reload the site. A **Film catalog** button appears at the top.

### 5. Load the 2026 films and your league

1. Click **Film catalog**, set the year to **2026**, click **Load from data/catalog/2026.json**, then **Save catalog**.
2. Go back to the home page and use **Start a league** to create your league.
3. If you have a season file (a `.json` file with a past season's players and picks), open the league's **Commissioner** tab and click **Choose season file**. The file is read in your browser and saved only to that league; it never goes into this repository.
4. Copy the **invite link** and send it to the group. After joining, each person picks which player they are.

### 6. Check the daily box office update

1. Open the **Actions** tab. If GitHub asks, click to enable workflows.
2. Choose **Update box office** → **Run workflow** to run it once now.
3. When it turns green, a new commit appears with fresh numbers in `data/boxoffice/`, and the site uses them within a minute or two. After that it runs every day at 10 AM Eastern.

If a run fails, GitHub emails you. The usual cause is that Box Office Mojo changed its page layout. Nothing bad is saved when that happens; the site keeps the last good numbers.

---

## Each year

1. **Before the draft (early January):** in **Film catalog**, switch to the new year and add the release calendar. Paste rows straight from a spreadsheet (Title, Release date, Director, Cast, Studio).
2. **Start the season:** on the league's **Commissioner** tab, click **Create season**. It copies the players, and sets the draft for January 15 and the final tally for January 15 of the following year. Change any of it if needed.
3. **Draft night:** open **Draft room**, set or shuffle the order, and click **Start the draft**. Everyone keeps the page open; picks appear instantly.
4. **During the year:** nothing to do. Grosses update every morning. If a drafted film leaves the calendar, activate that player's backup on the **Teams** tab and choose which pick it replaces.
5. **Release title differences:** if a released film shows no gross, Box Office Mojo probably lists it under another name. In **Film catalog**, the **Released films with no gross found** box lets you pick the matching title.

---

## How it fits together

| Part | Where | What it does |
| --- | --- | --- |
| Site | `index.html`, `css/`, `js/` | Plain HTML and JavaScript; no build step. GitHub Pages serves it. |
| Leagues, seasons, picks, film catalog | Firebase Firestore | Live data; the rules in `firestore.rules` decide who may change what. |
| Box office numbers | `data/boxoffice/` | Written daily by `scripts/update-boxoffice.mjs` via `.github/workflows/boxoffice.yml`. One snapshot per day powers the "race" chart. |
| Starter data | `data/catalog/2026.json` | The 2026 release calendar. |

**Who can do what**

- Anyone with a league's address can view it without signing in.
- Signed-in members (joined through the invite link) can link themselves to one open player spot and make that player's picks during a live draft, on that player's turn only.
- Commissioners can change their own league: players, dates, picks, backups, rules and other commissioners.
- Site admins edit the shared film catalog.

**A note on Box Office Mojo.** The daily update scrapes one public page once a day, like the spreadsheet's `IMPORTHTML` did. That's fine for a group of friends. If the site ever grew into something large or public, a licensed data source would be the right move.
