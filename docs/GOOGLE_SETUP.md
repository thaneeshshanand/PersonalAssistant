# Connecting Google Calendar

The assistant talks to Google Calendar directly from your Mac, using an OAuth client that belongs to you. Creating one takes about ten minutes, is free, and is done once.

Sign in to the Google Cloud console with the Google account whose calendar you want the assistant to use.

The app's side of this has been tested against a stand-in for Google, not yet against Google itself. If a step below does not go as described, the message the app shows is the thing to pass on.

## 1. Create a project

1. Open <https://console.cloud.google.com/projectcreate>.
2. **Project name**: `Personal Assistant` (any name works). Click **Create**.
3. Make sure the new project is the one selected in the project picker at the top of the page.

## 2. Switch on the Calendar API

1. Open <https://console.cloud.google.com/flows/enableapi?apiid=calendar-json.googleapis.com>.
2. Confirm the project and click through until it says the API is enabled.

## 3. Set up the consent screen

1. Open the menu (☰) and go to **Google Auth platform > Branding**.
2. Click **Get Started**.
3. **App Information**: App name `Personal Assistant`; User support email: your own address. Click **Next**.
4. **Audience**: choose **External**. (**Internal** exists only for projects inside a Google Workspace organisation. If you are offered **Personal**, choose that instead: it limits the app to your own account, and you can then skip section 4.) Click **Next**.
5. **Contact Information**: your own email address. Click **Next**.
6. **Finish**: tick **I agree to the Google API Services: User Data Policy**. Click **Continue**, then **Create**.

You do not need to add anything under **Data Access**. The assistant asks for the access it needs when you connect.

## 4. Publish the app

Until you do this, Google signs the assistant out every seven days.

1. Go to **Google Auth platform > Audience**.
2. Under **Publishing status**, click **Publish app** and confirm. The status changes to **In production**.

This does not make anything public and needs no review. Because Google has not reviewed the app, it will show a "Google hasn't verified this app" warning when you connect. That warning is about your own app; you get past it once, in section 6.

## 5. Create the client

1. Go to **Google Auth platform > Clients** and click **Create Client**.
2. **Application type**: **Desktop app**.
3. **Name**: `Personal Assistant (Mac)`.
4. **Use this client for an AI-powered agent**: tick it. Google asks for this when an app is an AI agent acting for you, which this is. It grants nothing extra. The app has not yet been tried with a client created this way; if connecting or reading the calendar fails in a way that mentions the client, create a second client without the box ticked.
5. Click **Create**.
6. A dialog shows the **Client ID** and the **Client secret**. Copy both now, or click **Download JSON**. The secret is shown this once only. If you lose it, open the client and add a new secret.

## 6. Connect in the app

1. Open the assistant and go to **Calendar**.
2. Paste the **Client ID** and **Client secret**.
3. Choose what the assistant may do: **Read my calendar**, or **Read and change my calendar**.
4. Click **Connect**. Your browser opens on Google's sign-in page.
5. Choose your account. On the "Google hasn't verified this app" page, click **Advanced** and then the link to go to Personal Assistant.
6. Click **Allow**. The browser says you can close the tab, and the app shows your calendar.

## Good to know

- **What the assistant can then do** is still governed by Permissions. Reading runs by itself, creating and editing events asks first, deleting always asks, and inviting other people is off until you switch it on.
- **What is stored**: the client ID, the client secret and Google's sign-in token, all in the app's encrypted secret store. None of them is ever shown to the model.
- **Changing your mind about access**: connecting for reading only and later wanting changes means clicking Connect again with the other choice. Google asks you to approve the wider access.
- **Disconnecting**: **Calendar > Disconnect** withdraws the assistant's access at Google and erases the token. You can also see and remove it at <https://myaccount.google.com/connections>.
- **School and work accounts**: an administrator can block apps like this one from the calendar. If connecting ends with a message from your organisation, use a personal Google account or ask the administrator.
- **If you stop using it**: Google deletes a client that has not been used for six months, after a 30-day warning by email. Create a new one if that happens.
- **Left in Testing instead of publishing?** Then add your own address under **Audience > Test users**, and expect to reconnect every seven days.
