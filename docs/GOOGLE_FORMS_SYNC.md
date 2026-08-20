# Real-Time Google Forms Sync Guide

This guide walks you through connecting any **Google Form** (and its linked Google Sheet) to The Bruin Group ATS for automatic, real-time application ingestion.

---

## How It Works

1. A prospective new member (PNM) submits the Google Form.
2. Google automatically adds a row to your linked Google Sheet.
3. A lightweight **Google Apps Script** running in Google Sheets triggers instantly (`onFormSubmit`) and sends the submission to the ATS via a secure webhook.
4. The ATS validates the submission, maps question titles to database fields, and creates or updates the applicant's profile in the active recruitment cycle.

---

## 5-Minute Setup Instructions

### Step 1: Link your Google Form to a Google Sheet
1. Open your Google Form in Google Drive.
2. Click the **Responses** tab at the top.
3. Click **Link to Sheets** (or the green Sheets icon) to create or select a Google Sheet.

---

### Step 2: Open Apps Script in the Google Sheet
1. Open the Google Sheet created in Step 1.
2. In the top menu, click **Extensions** $\rightarrow$ **Apps Script**.
3. Delete any default code in the editor (`function myFunction() { ... }`).

---

### Step 3: Paste the ATS Sync Script
1. In the ATS, navigate to **Admin $\rightarrow$ Import applicants $\rightarrow$ Google Forms Sync** tab.
2. Click **"Copy Google Apps Script Code"** (this copy will already have your project's URL and cycle webhook secret pre-filled).
3. Alternatively, copy the template from [`scripts/google-forms-sync.gs`](../scripts/google-forms-sync.gs) and fill in your:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `WEBHOOK_SECRET`
4. Paste the code into the Apps Script editor.
5. Click the **Save** icon (diskette icon) or press `Cmd + S` / `Ctrl + S`.

---

### Step 4: Install the Automatic Form Trigger
1. Return to your Google Sheet tab and **refresh the page**.
2. You will see a new menu in the toolbar called **"TBG ATS"**.
3. Click **TBG ATS $\rightarrow$ Authorize & Install Form Trigger**.
4. When prompted by Google, grant permission to run the script for your sheet.
5. You will see a confirmation alert: *"Trigger Installed Successfully!"*

---

### Step 5: Test the Connection
1. In the Google Sheet, click **TBG ATS $\rightarrow$ Test ATS Connection**.
2. A success modal will confirm that the connection to your active recruitment cycle is working.
3. Check the **Applicants** tab in the ATS to verify the test candidate is present.

---

## Features & Utilities

### 1. Manual Sync / Backfill Previous Submissions
If people already submitted responses before you installed the script, you don't need to re-enter them:
- Click **TBG ATS $\rightarrow$ Sync All Unsynced Applications**.
- The script will scan all existing rows, send any that have not been synced yet, and mark them as `Synced` in column `ATS Sync Status`.

### 2. Handling Resumes & File Uploads
- When candidates upload a resume in Google Forms, Google puts a Google Drive link in the sheet column.
- The ATS automatically saves this link. When reviewers view the applicant in the ATS, clicking the resume opens the Google Drive document directly.
- **Tip**: Make sure the Google Drive folder where Google Forms stores uploaded files has appropriate sharing permissions for club reviewers (or anyone with the link).

### 3. What if Questions in Google Forms Change?
- **Reordering questions**: 100% safe. The script keys off question names, not column numbers.
- **Rephrasing questions**: The sync engine uses fuzzy keyword matching (e.g. `"First Name"`, `"Legal First Name"`, and `"What is your first name?"` all map to `first_name`).
- **Adding new questions**: Existing candidate data syncs uninterrupted; new prompts can be matched to cycle essay questions.
