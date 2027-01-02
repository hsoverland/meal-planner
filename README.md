# Meal planner

A self-hosted vegetarian meal planner. Plan the week, get one grocery list for everyone, track leftovers, and print calendars and recipes. It works on phones and computers, with separate accounts and portion sizes. No outside services needed.

## 1. Make a dataset

In TrueNAS SCALE 24.10 or newer, go to **Datasets** and create one called `meal-planner` in your pool. Your plans, accounts and backups are kept there.

## 2. Install

1. Go to **Apps > Discover Apps**, open the three-dot menu and pick **Install via YAML**.
2. Name it `meal-planner` and paste in [`truenas.yaml`](truenas.yaml).
3. Change `tank` to your pool's name, on the line marked `<-- your pool`.
4. Save, and wait for it to say Running. Then open `http://YOUR-TRUENAS-IP:8095`.

**Already installed from the zip?** Your data is already in the right place. Edit the app in TrueNAS and replace its YAML with the new file. The old `app` folder isn't used any more.

## 3. Create your account

Open the app straight after installing it. The first person to open it creates the admin account, so do that before sharing the address. After that, new people need an invite.

If you used the first version of this app, your old plan and recipes move into your new account by themselves.

## 4. Use it away from home, and as a phone app

This needs [Tailscale](https://tailscale.com) running on your TrueNAS server and on your phone. With both on, `http://YOUR-SERVER'S-TAILSCALE-IP:8095` works in a browser from anywhere.

Phones only install apps from an `https://` address. To get one:

1. In the Tailscale admin console, open **DNS** and turn on **MagicDNS** and **HTTPS Certificates**.
2. In TrueNAS, open the shell of your Tailscale app's container and run `tailscale serve --bg --https=8443 http://127.0.0.1:8095`. The Tailscale app needs **Host Network** turned on.
3. On your phone, open the address it prints, like `https://YOUR-SERVER.YOUR-TAILNET.ts.net:8443`.

Then add it to your home screen:

- **iPhone:** in Safari, tap Share, then **Add to Home Screen**.
- **Android:** in Chrome, open Account in the app and tap **Install on this device**, or use the Chrome menu.

If your phone can't reach the server, the app shows the last copy it saw. Changes wait on the phone and sync when it reconnects. Two people can change the same week at once. Only edits to the very same meal or item replace each other.

On iPhone, the home screen app asks you to sign in again the first time. That's normal.

## Finding your way around

- **Today:** the bars show each day's protein, carbs and fat against your calorie goal. Tick meals off as you eat them, or add something that wasn't planned. **Start cooking** shows a recipe one step at a time, with timers. Keep the app open to hear them. On a computer, the grocery list sits beside it.
- **Plan:** all seven days. **Fill week** adds a ready-made week. On a computer you can also edit the whole week here.
- **Shop:** the grocery list for the week. Tap **Have it** and enter how much you have, in grams, ounces, cups or packages. The app takes it off what the week needs and lists only what's missing. If the plan changes, the amounts update.
- **Progress:** your weight trend, how the last seven days went, and calorie steps that lower your goal by themselves on the dates you pick.
- **Recipes:** search, add and edit recipes. Meals and snacks have their own lists. Tap **+** to put one on a day.

The round button with your initial opens Account. That's also where you pick light or dark mode.

## Printing

Tap **Print** in Plan or Shop. Pick one to four weeks, then any mix of the weekly calendar, grocery list, recipes for those meals and a blank calendar. Recipe amounts can match your plan or stay as written.

Recipe cards print four to a page. Type shrinks a little so long recipes fit, and one that still doesn't gets half a page or more.

In **Recipes**, **Print all** makes a book of all the meals. Search or pick a meal type first to print only those. Snacks and sweets are left out, here and in the weekly recipes, but you can open one and print it by itself. Open a recipe to print just that one.

To get a PDF, choose "Save as PDF" as the printer.

## Ordering every two weeks

In **Shop**, tap **Every week** and pick **Every 2 weeks** and the Monday the first order is for. Plan and Shop then show two weeks together, one list covers both, and **Fill 2 weeks** plans them in one go. Fresh food for the second week gets a tip, such as freezing the buns or buying the broccoli frozen. The setting is shared by everyone in the group.

## Leftovers

Tick things off as you shop, or tap **Got it all** at the end. The app remembers how much you bought and takes what's left off the next week's list.

- **Groceries:** the rest of an opened package counts next week. Short-lived food drops off by itself after a week or so, and the list reminds you to check it first. The timings are rough, so trust your eyes and nose over the app.
- **Cooked portions:** extras are used the next time you plan that meal. After four days the app assumes you froze them, and Today reminds you to thaw them the day before. If they're gone, open the meal and tick **I don't have these leftovers**.
- **Rice:** Today tells you when to start the rice cooker and how much dry rice covers the week. The grocery list counts it dry.
- **Staples:** once ticked off, they stay off the list until you tap **Ran out** under **Already have**.

If the app has an amount wrong, tap **Edit** and type the real one.

## Sharing with someone

1. In the app, open Account from the Today tab, tap your group's name, then **Invite someone**. Create the link from an address they can open too, because the link uses whatever address you have open.
2. At home, they only need your Wi-Fi. To use it elsewhere, they need the Tailscale app and access to your server. Sharing the server in Tailscale can also expose its other apps and the TrueNAS page, so use Tailscale's access controls to allow them only port 8443.
3. They open your invite link and create their own user name and password.

Everyone in a group shares the calendar, recipes and grocery list. What you tick off as eaten, foods you type in, your weight and your goals are private: the app never shows them to anyone else, not even the admin. They are kept unencrypted on the server, so whoever manages it could open the files. Tap a meal to choose who's eating, change someone's portion, or add guests. You can belong to more than one group, for example one shared and one just for you.

**Portion sizes:** a portion of 1 is the recipe as written. Each person sets a usual size under Account, and **Match portion to calories** works it out from their daily calories. Groceries add up everyone's portions. For anything cooked in one pot or pan, open the meal, type in the full weight and the empty dish's weight, and the app shows how many grams a portion is.

Recipes that make several servings are sized to what your group will eat over the next four days. Amounts are rounded to quarter batches where that's close, and portions stretch or shrink a little (12% at most) so nothing is left over. Open a meal to cook a different amount, such as a full batch to freeze. Weigh the finished pan and the app lists how many containers to fill for each person, and how much goes in each.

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
    "cal": 500, "protein": 33, "carbs": 55, "fat": 14, "fiber": 9, "sodium": 400,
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
- For updates, see [Updates](#updates).

## Updates

The YAML always points at the newest version, so you never have to edit it to update. Pick either way:

**Automatic.** In TrueNAS, go to **System > Advanced Settings > Cron Jobs > Add**:

- **Command:** `midclt call -j app.pull_images meal-planner`
- **Run As User:** `root`
- **Schedule:** daily, at a time you're awake, because the update notification goes out then. The app is offline for a few seconds while it restarts.

**By hand.** Run `sudo midclt call -j app.pull_images meal-planner` in **System > Shell**.

Both download the newest version and restart the app. If you gave the app another name in TrueNAS, use that name.

**Notifications.** In the app, open **Account > Notifications** and tap **Turn on**, once on each phone or computer. It needs the `https://` address, and on iPhone the app has to be on your Home Screen first. Admins hear when a version is ready to install. Everyone hears once it's installed.

The server checks GitHub every 3 hours for new versions. To turn that off, add `UPDATE_CHECK: "off"` under `environment` in the YAML. Notifications travel through Google, Apple, Mozilla or Microsoft, depending on the browser. They're encrypted, so those services can't read them.

## If it doesn't work

Open the app in TrueNAS and check its logs.

- **Bind source path does not exist:** the pool name or dataset in the YAML is wrong.
- **Unauthorized or denied while pulling the image:** the package on GitHub is still private. Make it public, or sign in to `ghcr.io` in TrueNAS under the apps configuration.
- **Cannot write to /storage/data:** check that the dataset isn't read-only.
- **Port already in use:** change `8095` to another number.
- **The https address doesn't load:** check that Tailscale is on, and that HTTPS Certificates is turned on in the console.

## For developers

There's no build step. Notifications need `pip install cryptography`; everything else runs without it: `DATA_DIR=./data python3 app/server.py`, then open http://localhost:8000. Every push to `main` is tested and published as a new image. To test an image yourself:

```
docker build -t meal-planner:test . && tests/smoke.sh meal-planner:test
```

To announce a version, raise the number in `app/version.json` and list what's new. Changes pushed without a new number are published quietly.
