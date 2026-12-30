# Meal planner

A self-hosted vegetarian meal planner. Plan the week, get one grocery list for everyone, track leftovers, and print calendars and recipes. It works on phones and computers, with separate accounts and portion sizes. No outside services needed.

## 1. Make a dataset

In TrueNAS SCALE 24.10 or newer, go to **Datasets** and create one called `meal-planner` in your pool. Your plans, accounts and backups are kept there.

## 2. Choose an install

| | [`truenas.yaml`](truenas.yaml) | [`truenas-tailscale.yaml`](truenas-tailscale.yaml) |
| --- | --- | --- |
| Use it in a browser at home | Yes | Yes |
| Install it as a phone app, with offline use | No | Yes |
| Reach it from the store | No | Yes |
| Needs a Tailscale account | No | Yes |

You can start with the first and switch later. Your data stays in the dataset.

**Only for the Tailscale version, first:**

1. Create an account at tailscale.com and install the Tailscale app on your phone.
2. In the Tailscale admin console, open **DNS**. Turn on **MagicDNS** and **HTTPS Certificates**.
3. Go to **Settings > Keys** and generate an auth key. You'll paste it into TrueNAS in place of `PASTE-YOUR-AUTH-KEY-HERE`. Don't save it in this repo.

## 3. Install

1. Go to **Apps > Discover Apps**, open the three-dot menu and pick **Install via YAML**.
2. Name it `meal-planner` and paste in the file.
3. Change `tank` to your pool's name (one place, or two in the Tailscale file).
4. Save, and wait for it to say Running.

- At home, open `http://YOUR-TRUENAS-IP:8095`.
- With Tailscale, open `https://meals.YOUR-TAILNET.ts.net`. The exact address is in the Tailscale admin console under Machines. The first visit can take a minute while the certificate is made.

After it connects, turn on **Disable key expiry** for the `meals` machine in the Tailscale console, so it doesn't sign out in a few months.

**Already installed from the zip?** Your data is already in the right place. Edit the app in TrueNAS and replace its YAML with the new file. The old `app` folder isn't used any more. With Tailscale, your sign-in is kept too.

## 4. Create your account

Open the app straight after installing it. The first person to open it creates the admin account, so do that before sharing the address. After that, new people need an invite.

If you used the first version of this app, your old plan and recipes move into your new account by themselves.

## 5. Put it on your phone

Turn on Tailscale on the phone and open the `https://` address.

- **iPhone:** in Safari, tap Share, then **Add to Home Screen**.
- **Android:** in Chrome, open Account in the app and tap **Install on this device**, or use the Chrome menu.

If your phone can't reach the server, the app shows the last copy it saw. Changes wait on the phone and sync when it reconnects. Two people can change the same week at once. Only edits to the very same meal or item replace each other.

On iPhone, the home screen app asks you to sign in again the first time. That's normal.

## Finding your way around

- **Today:** one day at a time, dinner first. Tap another date to see that day. On a computer, the grocery list sits beside it.
- **Week:** all seven days. **Fill week** adds a ready-made week. On a computer you can also edit the whole week here.
- **Shop:** the grocery list for the week. Tap **Have it** and enter how much you have, in grams, ounces, cups or packages. The app takes it off what the week needs and lists only what's missing. If the plan changes, the amounts update.
- **Recipes:** search, add and edit recipes.

The round button with your initial opens Account.

## Printing

Tap **Print** in Week or Shop. Pick one to four weeks, then any mix of the weekly calendar, grocery list, recipes for those meals and a blank calendar. Recipe amounts can match your plan or stay as written.

In **Recipes**, **Print all** makes the whole recipe book. Search or pick a meal type first to print only those. Open a recipe to print just that one.

To get a PDF, choose "Save as PDF" as the printer.

## Leftovers

Tick things off as you shop, or tap **Got it all** at the end. The app remembers how much you bought and takes what's left off the next week's list.

- **Groceries:** the rest of an opened package counts next week. Short-lived food drops off by itself after a week or so, and the list reminds you to check it first. The timings are rough, so trust your eyes and nose over the app.
- **Cooked portions:** extras are used the next time you plan that meal. After four days the app assumes you froze them, and Today reminds you to thaw them the day before. If they're gone, open the meal and tick **I don't have these leftovers**.
- **Rice:** Today tells you when to start the rice cooker and how much dry rice covers the week. The grocery list counts it dry.
- **Staples:** once ticked off, they stay off the list until you tap **Ran out** under **Already have**.

If the app has an amount wrong, tap **Edit** and type the real one.

## Sharing with someone

1. In the app, tap the group name in the top right, then **Invite someone**. Create the link while you're on the `https://` address, because the link uses whatever address you have open.
2. Give them access to the app in Tailscale: in the admin console, open **Machines**, find `meals` and choose **Share**. They need the Tailscale app and their own account. They only get access to this one machine.
3. They open your invite link and create their own user name and password.

Everyone in a group shares the calendar, recipes and grocery list. Tap a meal to choose who's eating, change someone's portion, or add guests. You can belong to more than one group, for example one shared and one just for you.

**Portion sizes:** a portion of 1 is the recipe as written. Each person sets a usual size under Account, and **Match portion to calories** works it out from their daily calories. Groceries add up everyone's portions. For a shared pot, type in the cooked weight and the app shows how many grams each person gets.

Recipes that make several servings are cooked in full batches, with half batches added when needed. The app plans leftovers for up to four days.

## Adding recipes

Go to **Recipes > Add recipes**. You can use a link, files, pasted text or a form. The app shows the shopping amounts it worked out before saving, so check them there. Some websites block automatic reading. Paste the text for those.

Text files should have a title on the first line, then a line that says `Ingredients`, then a line that says `Steps`.

A `.json` file can hold many recipes, and they're added straight away. Amounts in `batch` are for the whole recipe. Amounts in `per` are for each serving. Items the app already knows can be used by their key (see `app/seed.json`), and new ones go under `items`:

```
{
  "items": {
    "tempeh": {"name": "Tempeh", "aisle": "Dairy, eggs and tofu", "unit": "g", "pack": 227, "word": "pack", "size": "8 oz"}
  },
  "recipes": [{
    "title": "Tempeh rice bowl",
    "slots": ["lunch", "dinner"],
    "time": "20 min",
    "yields": 2,
    "cal": 500, "protein": 33, "sodium": 400,
    "batch": [["tempeh", 227], ["soy", 0]],
    "per": [["dryrice", 29]],
    "lines": ["8 oz (227 g) tempeh", "2 tbsp soy sauce", "½ cup (80 g) cooked rice"],
    "steps": ["Brown the tempeh.", "Add the soy sauce.", "Serve over the rice."]
  }]
}
```

Slots: `breakfast`, `lunch`, `snack`, `dinner`, `sweet`, `extra`.
Aisles: `Produce`, `Dairy, eggs and tofu`, `Frozen`, `Pantry`, `Bakery`, `Other`, `Staples`.

## Safety, backups and updates

- Don't forward port 8095 on your router. Anyone who can open the app can change it.
- Over plain http, passwords can be read by others on your network. Use the `https://` address when you can.
- The admin can reset someone's password or delete their account under Account.
- Forgot the admin password? In TrueNAS, open the shell for the `meal-planner` container and run `python /app/server.py --reset YOUR-USER-NAME`.
- Everything is in the `data` folder. The app also keeps daily copies in `data/backups`, for the last 14 days with changes. Add the dataset to your snapshots too.
- To update, use **Update** on the app in TrueNAS when it's offered. If it isn't, go to **Apps > Configuration > Manage Container Images**, pull `ghcr.io/hsoverland/meal-planner` with the tag `latest`, then stop and start the app.

## If it doesn't work

Open the app in TrueNAS and check its logs.

- **Bind source path does not exist:** the pool name or dataset in the YAML is wrong.
- **Unauthorized or denied while pulling the image:** the package on GitHub is still private. Make it public, or sign in to `ghcr.io` in TrueNAS under the apps configuration.
- **Cannot write to /storage/data:** check that the dataset isn't read-only.
- **Port already in use:** change `8095` to another number.
- **The https address doesn't load:** check that Tailscale is on, and that HTTPS Certificates is turned on in the console.

## For developers

There's no build step and nothing to install: `DATA_DIR=./data python3 app/server.py`, then open http://localhost:8000. Every push to `main` is tested and published as a new image. To test an image yourself:

```
docker build -t meal-planner:test . && tests/smoke.sh meal-planner:test
```
