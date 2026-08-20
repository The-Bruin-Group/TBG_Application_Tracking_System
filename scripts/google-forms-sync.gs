/**
 * The Bruin Group — ATS Google Forms Real-Time Sync Script
 * 
 * Instructions:
 * 1. In your Google Sheet linked to the Google Form, go to Extensions -> Apps Script.
 * 2. Paste this entire script into the editor.
 * 3. Replace SUPABASE_URL, SUPABASE_ANON_KEY, and WEBHOOK_SECRET with your project values
 *    (copied from the ATS /import screen).
 * 4. Run `setupTrigger()` once from the toolbar to enable automatic syncing on form submit.
 */

// ============================================================================
// CONFIGURATION (Copy from ATS /import screen)
// ============================================================================
var CONFIG = {
  // Your Supabase Project URL (e.g., "https://xyz.supabase.co")
  SUPABASE_URL: "YOUR_SUPABASE_URL",
  
  // Your Supabase Anon Key
  SUPABASE_ANON_KEY: "YOUR_SUPABASE_ANON_KEY",
  
  // The Webhook Secret for this recruitment cycle
  WEBHOOK_SECRET: "YOUR_WEBHOOK_SECRET",
  
  // Target Cycle ID (leave empty to automatically sync into the live active cycle)
  CYCLE_ID: "",
  
  // Name of the status column in the Google Sheet
  STATUS_COLUMN_NAME: "ATS Sync Status",
  TIMESTAMP_COLUMN_NAME: "ATS Synced At"
};

// ============================================================================
// EVENT HANDLERS & TRIGGERS
// ============================================================================

/**
 * Creates custom menu in Google Sheets on open.
 */
function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu("TBG ATS")
    .addItem("Sync All Unsynced Applications", "syncAllUnsynced")
    .addItem("Test ATS Connection", "testConnection")
    .addSeparator()
    .addItem("Authorize & Install Form Trigger", "setupTrigger")
    .addToUi();
}

/**
 * Automatic trigger called on every Form Submit.
 */
function onFormSubmit(e) {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    var row = e ? e.range.getRow() : sheet.getLastRow();
    syncRow(sheet, row);
  } catch (err) {
    Logger.log("Error in onFormSubmit: " + err.toString());
  }
}

/**
 * Sets up the installable trigger on form submission.
 */
function setupTrigger() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet();
  
  // Remove any existing triggers to avoid duplicates
  var triggers = ScriptApp.getUserTriggers(sheet);
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "onFormSubmit") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  
  // Create new installable trigger for form submission
  ScriptApp.newTrigger("onFormSubmit")
    .forSpreadsheet(sheet)
    .onFormSubmit()
    .create();
    
  SpreadsheetApp.getUi().alert(
    "✅ Trigger Installed Successfully!",
    "Google Forms submissions will now automatically sync to TBG ATS in real time.",
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

// ============================================================================
// SYNC ENGINE
// ============================================================================

/**
 * Syncs a single row from the Google Sheet to Supabase.
 */
function syncRow(sheet, rowNumber) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var values = sheet.getRange(rowNumber, 1, 1, sheet.getLastColumn()).getValues()[0];
  
  // Find or create status columns
  var statusColIdx = getOrCreateColumn(sheet, headers, CONFIG.STATUS_COLUMN_NAME);
  var timeColIdx = getOrCreateColumn(sheet, headers, CONFIG.TIMESTAMP_COLUMN_NAME);
  
  // Build submission object mapping column header to row value
  var payload = {};
  for (var i = 0; i < headers.length; i++) {
    var header = headers[i];
    if (!header || header === CONFIG.STATUS_COLUMN_NAME || header === CONFIG.TIMESTAMP_COLUMN_NAME) {
      continue;
    }
    var val = values[i];
    if (val instanceof Date) {
      val = val.toISOString();
    }
    payload[header] = String(val !== undefined && val !== null ? val : "").trim();
  }
  
  var result = sendToSupabase(payload);
  
  if (result.ok) {
    sheet.getRange(rowNumber, statusColIdx).setValue("Synced (" + (result.action || "saved") + ")");
    sheet.getRange(rowNumber, timeColIdx).setValue(new Date().toLocaleString());
  } else {
    sheet.getRange(rowNumber, statusColIdx).setValue("Error: " + (result.error || "Failed"));
    sheet.getRange(rowNumber, timeColIdx).setValue(new Date().toLocaleString());
  }
  
  return result;
}

/**
 * Syncs all rows that do not currently have a "Synced" status.
 */
function syncAllUnsynced() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  
  if (lastRow <= 1) {
    SpreadsheetApp.getUi().alert("No applicant data found in this sheet.");
    return;
  }
  
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var statusColIdx = getOrCreateColumn(sheet, headers, CONFIG.STATUS_COLUMN_NAME);
  
  var statusValues = sheet.getRange(2, statusColIdx, lastRow - 1, 1).getValues();
  var syncedCount = 0;
  var errorCount = 0;
  
  for (var i = 0; i < statusValues.length; i++) {
    var rowNum = i + 2;
    var status = String(statusValues[i][0] || "");
    
    // Only sync if not already successfully synced
    if (!status.startsWith("Synced")) {
      var res = syncRow(sheet, rowNum);
      if (res.ok) {
        syncedCount++;
      } else {
        errorCount++;
      }
    }
  }
  
  SpreadsheetApp.getUi().alert(
    "Sync Complete",
    "Processed rows.\n✅ Synced: " + syncedCount + "\n⚠️ Errors: " + errorCount,
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/**
 * Sends the payload to Supabase RPC endpoint.
 */
function sendToSupabase(payload) {
  var endpoint = CONFIG.SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1/rpc/sync_form_submission";
  
  var body = {
    payload: payload,
    p_secret: CONFIG.WEBHOOK_SECRET,
    p_cycle: CONFIG.CYCLE_ID || null
  };
  
  var options = {
    method: "post",
    contentType: "application/json",
    headers: {
      "apikey": CONFIG.SUPABASE_ANON_KEY,
      "Authorization": "Bearer " + CONFIG.SUPABASE_ANON_KEY
    },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  };
  
  try {
    var response = UrlFetchApp.fetch(endpoint, options);
    var code = response.getResponseCode();
    var text = response.getContentText();
    
    if (code >= 200 && code < 300) {
      var json = JSON.parse(text);
      return json;
    } else {
      return { ok: false, error: "HTTP " + code + ": " + text };
    }
  } catch (err) {
    return { ok: false, error: err.toString() };
  }
}

/**
 * Tests connection to the ATS with a mock payload.
 */
function testConnection() {
  var ui = SpreadsheetApp.getUi();
  
  if (!CONFIG.SUPABASE_URL || CONFIG.SUPABASE_URL === "YOUR_SUPABASE_URL") {
    ui.alert("⚠️ Missing Supabase URL", "Please update CONFIG.SUPABASE_URL at the top of the script.", ui.ButtonSet.OK);
    return;
  }
  
  var testPayload = {
    "Email": "ats_test_connection@bruingroup.org",
    "First Name": "Connection",
    "Last Name": "Test",
    "Graduation Year": "2028",
    "Major": "Business Economics",
    "GPA": "3.95",
    "Why The Bruin Group?": "Connection verification test from Google Sheets."
  };
  
  var res = sendToSupabase(testPayload);
  
  if (res.ok) {
    ui.alert(
      "✅ Connection Successful!",
      "Connected to cycle: " + (res.cycle_name || "Active Cycle") + "\nTest candidate: " + res.name + " (" + res.action + ")",
      ui.ButtonSet.OK
    );
  } else {
    ui.alert(
      "❌ Connection Failed",
      "Error: " + (res.error || JSON.stringify(res)),
      ui.ButtonSet.OK
    );
  }
}

/**
 * Finds a column index by name, or appends it to the header row if missing.
 */
function getOrCreateColumn(sheet, headers, columnName) {
  for (var i = 0; i < headers.length; i++) {
    if (headers[i] === columnName) {
      return i + 1;
    }
  }
  
  // Add new column
  var newColIdx = headers.length + 1;
  sheet.getRange(1, newColIdx).setValue(columnName);
  headers.push(columnName);
  return newColIdx;
}
