# Connecting Google Calendar

The assistant talks to Google Calendar directly from your Mac, using a Google sign-in client that belongs to you. Creating one is free and done once.

Connecting by route B has worked against Google itself (20 November 2026). Reading and changing events have otherwise been tested against a stand-in for Google, so if something does not go as described, the message the app shows is the thing to pass on.

There are two ways to create the client. Route B works for everyone. Route A is better where Google offers it, but it is not offered to every account: it is described in Google's help, yet did not appear in the console when this guide was first followed (November 2026). If the link in A1 does not show the options described there, use route B.

| | Route A: Personal mode | Route B: External, in Testing |
|---|---|---|
| Who can sign in | Only the Google account that created it | Accounts you list as test users |
| Stays signed in | Yes | No: Google ends the sign-in every 7 days |
| "Google hasn't verified this app" warning | Not shown | Shown each time you connect |
| Time | About 5 minutes | About 10 minutes |

Publishing an External app, which would also stop the 7-day sign-out, is not practical for personal use: Google requires a homepage and a privacy policy hosted on a domain you own.

Whichever route you take, sign in to the Google Cloud console with **the Google account whose calendar you want the assistant to use**.

## Route A: Personal mode

### A1. Create the project and the client

1. Open <https://console.cloud.google.com/auth/overview/personal>.
2. Under **Select or create a Personal mode project**, choose **Create a new project**. (Google names it `personal-mode-app` unless you change it.)
3. Under **Select an Application type**, choose **Desktop app**.
4. **Use this client for an AI-powered agent**: tick it. Google asks for this when an app is an AI agent acting for you, which this is. It grants nothing extra. The app has not yet been tried with a client created this way; if connecting or reading the calendar fails in a way that mentions the client, create another client without the box ticked.
5. Tick the box to accept the Terms of Service and click **Continue**.
6. The **OAuth client created** dialog shows the **Client ID** and the **Client secret**. Copy both now, or click **Download JSON**. The secret is shown this once only.

A project made this way cannot later be turned into an External one, and an existing External project cannot be turned into a Personal one. If you already started route B, this is a second, separate project; the first can be left alone or deleted.

### A2. Switch on the Calendar API

1. Open <https://console.cloud.google.com/flows/enableapi?apiid=calendar-json.googleapis.com>.
2. Make sure the Personal mode project is the one selected, and click through until it says the API is enabled.

Then go to [Connect in the app](#connect-in-the-app).

## Route B: External, in Testing

### B1. Create a project and switch on the Calendar API

1. Open <https://console.cloud.google.com/projectcreate>, name the project `Personal Assistant`, and click **Create**. Make sure it is the project selected at the top of the page.
2. Open <https://console.cloud.google.com/flows/enableapi?apiid=calendar-json.googleapis.com> and click through until it says the API is enabled.

### B2. Set up the consent screen

1. Open the menu (☰) and go to **Google Auth platform > Branding**. Click **Get Started**.
2. **App Information**: App name `Personal Assistant`; User support email: your own address. Click **Next**.
3. **Audience**: choose **External**. Click **Next**.
4. **Contact Information**: your own email address. Click **Next**.
5. **Finish**: tick **I agree to the Google API Services: User Data Policy**. Click **Continue**, then **Create**.

### B3. Add yourself as a test user

1. Go to **Google Auth platform > Audience**.
2. Under **Test users**, click **Add users**, enter the address of the Google account whose calendar you will connect, and save.

Leave **Publishing status** on **Testing**. The **Publish app** button stays greyed out without a homepage and privacy policy, and you do not need it.

### B4. Create the client

1. Go to **Google Auth platform > Clients** and click **Create Client**.
2. **Application type**: **Desktop app**. **Name**: `Personal Assistant (Mac)`.
3. **Use this client for an AI-powered agent**: tick it (see A1, step 4).
4. Click **Create**, then copy the **Client ID** and **Client secret** from the dialog, or click **Download JSON**. The secret is shown this once only. If you lose it, open the client and add a new secret.

## Connect in the app

1. Open the assistant and go to **Settings**, then **Google Calendar**.
2. Paste the **Client ID** and **Client secret**.
3. Choose what the assistant may do: **Read my calendar**, or **Read and change my calendar**.
4. Click **Connect**. Your browser opens on Google's sign-in page.
5. Choose your account. With route B you first see "Google hasn't verified this app": click **Advanced** and then the link to go to Personal Assistant. With route A that page does not appear.
6. Click **Allow** (or **Continue**). The browser says you can close the tab, and Settings shows the account as connected. Your events are on the **Calendar** screen.

With route B, Google ends the sign-in after seven days. Settings then says, under Google Calendar, that the sign-in is no longer accepted; click **Connect** again. The client is remembered, so it takes a few seconds.

## Good to know

- **What the assistant can then do** is still governed by Permissions. Reading runs by itself, creating and editing events asks first, deleting always asks, and inviting other people is off until you switch it on.
- **What is stored**: the client ID, the client secret and Google's sign-in token, all in the app's encrypted secret store. None of them is ever shown to the model.
- **Changing your mind about access**: connecting for reading only and later wanting changes means clicking **Allow changes** under Google Calendar in Settings. Google asks you to approve the wider access.
- **Changing to a different client**: under Google Calendar in Settings, disconnect, choose **Use a different client** and enter the new ID and secret. The sign-in made with the old client is withdrawn.
- **Disconnecting**: **Settings > Google Calendar > Disconnect** withdraws the assistant's access at Google and erases the token. You can also see and remove it at <https://myaccount.google.com/connections>.
- **School and work accounts**: an administrator can block apps like this one from the calendar, in either route. If connecting ends with a message from your organisation, use a personal Google account or ask the administrator.
- **Signing in with a different account** than the one that created a Personal mode client fails with `client_user_mismatch`.
- **If you stop using it**: Google deletes a client that has not been used for six months, after a 30-day warning by email. Create a new one if that happens.
