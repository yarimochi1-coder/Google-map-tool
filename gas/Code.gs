var SHEET_NAME = 'properties';
var HISTORY_SHEET_NAME = 'visit_history';
var HEADERS = ['id','lat','lng','address','name','status','building_age','deterioration','photo_url','memo','staff','roof_type','estimated_area','contract_amount','rejection_reason','revisit','last_visit_date','created_at','updated_at','user_id','visit_count','flyer_distributed','flyer_name','car_grade'];
var HISTORY_HEADERS = ['id','property_id','status','staff','visited_at','memo'];
var DAILY_STATS_NAME = 'daily_stats';
var DAILY_STATS_HEADERS = ['date','visits','contacts','face_to_face','measurements','appointments','contracts','notes'];
var LAYER_PINS_NAME = 'layer_pins';
var LAYER_PINS_HEADERS = ['id','lat','lng','name','address','memo','layer','created_at'];
var INQUIRIES_NAME = 'inquiries';
var INQUIRIES_HEADERS = ['id','date','count','memo','created_at'];
// アプリから削除したピンの記録。消えたピンを端末から復元するとき、削除したものまで戻さないために使う
var DELETED_SHEET_NAME = 'deleted_properties';
var DELETED_HEADERS = ['id','deleted_at'];

function doGet(e) {
  try {
    // ログイン画面が使う公開の値だけは、鍵なしで返す
    if (e.parameter.action === 'auth_config') return jsonResponse({ success: true, data: { clientId: scriptProp('GOOGLE_CLIENT_ID') } });
    var auth = authenticate(e.parameter.apiKey);
    if (!auth) return jsonResponse({ success: false, error: 'Unauthorized' });
    var action = e.parameter.action;
    switch (action) {
      case 'whoami': return jsonResponse({ success: true, data: sessionInfo(auth.role) });
      case 'list': return jsonResponse({ success: true, data: getAllProperties() });
      case 'get': return jsonResponse({ success: true, data: getPropertyById(e.parameter.id) });
      case 'dashboard': return jsonResponse({ success: true, data: getDashboard(e.parameter.date) });
      case 'history': return jsonResponse({ success: true, data: getHistory(e.parameter.property_id) });
      case 'analytics': return jsonResponse({ success: true, data: getAnalytics() });
      case 'daily_stats': return jsonResponse({ success: true, data: getDailyStats() });
      case 'layer_pins': return jsonResponse({ success: true, data: getLayerPins() });
      case 'inquiries': return jsonResponse({ success: true, data: getInquiries() });
      case 'deleted_ids': return jsonResponse({ success: true, data: getDeletedIds() });
      case 'flyer_plan': return jsonResponse({ success: true, data: getPlanFor(e.parameter.user) });
      case 'flyer_candidates': return jsonResponse({ success: true, data: getFlyerCandidates() });
      case 'blocked_roads': return jsonResponse({ success: true, data: getBlockedRoads() });
      default: return jsonResponse({ success: false, error: 'Unknown action: ' + action });
    }
  } catch (err) { return jsonResponse({ success: false, error: err.message }); }
}

function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);
    var action = body.action;
    // 端末の登録だけは、登録の中で相手を確かめる
    var registering = action === 'enroll' || action === 'google_login';
    var auth = registering ? null : authenticate(body.apiKey);
    // 相手の確認は順番待ちの前に済ませる（知らない人に順番を占有させない）
    if (action === 'enroll' && !authenticate(body.apiKey)) return jsonResponse({ success: false, error: 'Unauthorized' });
    var email = action === 'google_login' ? verifyGoogleToken(body.idToken) : '';
    if (action === 'google_login' && !roleOfEmail(email)) return jsonResponse({ success: false, error: 'not_allowed' });
    if (!registering) {
      if (!auth) return jsonResponse({ success: false, error: 'Unauthorized' });
      if (!mayRun(auth.role, action, body)) return jsonResponse({ success: false, error: 'forbidden' });
    }
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      switch (action) {
        case 'enroll': return jsonResponse(enrollDevice(body));
        case 'google_login': return jsonResponse(googleLogin(body, email));
        case 'create': return jsonResponse({ success: true, data: createProperty(body.data) });
        case 'update': {
          // 見つからないときは成功扱いにしない（以前は黙って捨てていた）。アプリ側が作り直して送り直す
          var updated = updateProperty(body.data);
          return jsonResponse(updated ? { success: true, data: updated } : { success: false, error: 'not_found' });
        }
        case 'delete': deleteProperty(body.data.id || body.id); return jsonResponse({ success: true });
        case 'bulkSync': return jsonResponse({ success: true, data: bulkSync(body.items) });
        case 'import': return jsonResponse({ success: true, data: bulkImport(body.data) });
        case 'log_visit': return jsonResponse({ success: true, data: logVisit(body.data) });
        case 'import_daily_stats': return jsonResponse({ success: true, data: importDailyStats(body.data) });
        case 'create_layer_pin': return jsonResponse({ success: true, data: createLayerPin(body.data) });
        case 'delete_layer_pin': deleteLayerPin(body.data.id || body.id); return jsonResponse({ success: true });
        case 'import_layer_pins': return jsonResponse({ success: true, data: importLayerPins(body.data) });
        case 'update_layer_pin': return jsonResponse({ success: true, data: updateLayerPin(body.data) });
        case 'add_inquiry': return jsonResponse({ success: true, data: addInquiry(body.data) });
        case 'delete_inquiry': deleteInquiry(body.data.id || body.id); return jsonResponse({ success: true });
        case 'save_flyer_plan': return jsonResponse({ success: true, data: saveFlyerPlan(body.data) });
        case 'save_flyer_candidates': return jsonResponse({ success: true, data: saveFlyerCandidates(body.data) });
        case 'save_flyer_pick': return jsonResponse({ success: true, data: saveFlyerPick(body.data) });
        case 'add_blocked_road': return jsonResponse({ success: true, data: addBlockedRoad(body.data) });
        case 'remove_blocked_road': return jsonResponse({ success: true, data: removeBlockedRoad(body.data) });
        default: return jsonResponse({ success: false, error: 'Unknown action: ' + action });
      }
    } finally { lock.releaseLock(); }
  } catch (err) { return jsonResponse({ success: false, error: err.message }); }
}

function getSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) { sheet = ss.insertSheet(SHEET_NAME); sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]); }
  var firstRow = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0];
  for (var i = 0; i < HEADERS.length; i++) {
    if (firstRow[i] !== HEADERS[i]) sheet.getRange(1, i + 1).setValue(HEADERS[i]);
  }
  return sheet;
}

function getHistorySheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(HISTORY_SHEET_NAME);
  if (!sheet) { sheet = ss.insertSheet(HISTORY_SHEET_NAME); sheet.getRange(1, 1, 1, HISTORY_HEADERS.length).setValues([HISTORY_HEADERS]); }
  return sheet;
}

function getDailyStatsSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(DAILY_STATS_NAME);
  if (!sheet) { sheet = ss.insertSheet(DAILY_STATS_NAME); sheet.getRange(1, 1, 1, DAILY_STATS_HEADERS.length).setValues([DAILY_STATS_HEADERS]); }
  return sheet;
}

function getDailyStats() {
  var sheet = getDailyStatsSheet();
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];
  var headers = data[0];
  var results = [];
  for (var i = 1; i < data.length; i++) {
    var obj = {};
    for (var j = 0; j < headers.length; j++) obj[headers[j]] = data[i][j];
    obj.visits = Number(obj.visits) || 0;
    obj.contacts = Number(obj.contacts) || 0;
    obj.face_to_face = Number(obj.face_to_face) || 0;
    obj.measurements = Number(obj.measurements) || 0;
    obj.appointments = Number(obj.appointments) || 0;
    obj.contracts = Number(obj.contracts) || 0;
    results.push(obj);
  }
  return results;
}

function getLayerPinsSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(LAYER_PINS_NAME);
  if (!sheet) { sheet = ss.insertSheet(LAYER_PINS_NAME); sheet.getRange(1, 1, 1, LAYER_PINS_HEADERS.length).setValues([LAYER_PINS_HEADERS]); }
  return sheet;
}

function getLayerPins() {
  var sheet = getLayerPinsSheet();
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];
  var headers = data[0];
  var results = [];
  for (var i = 1; i < data.length; i++) {
    var obj = {};
    for (var j = 0; j < headers.length; j++) obj[headers[j]] = data[i][j];
    obj.lat = Number(obj.lat);
    obj.lng = Number(obj.lng);
    results.push(obj);
  }
  return results;
}

function createLayerPin(data) {
  var sheet = getLayerPinsSheet();
  var id = data.id || Utilities.getUuid();
  var now = new Date().toISOString();
  var row = LAYER_PINS_HEADERS.map(function(h) {
    if (h === 'id') return id;
    if (h === 'created_at') return data.created_at || now;
    return data[h] || '';
  });
  sheet.appendRow(row);
  data.id = id;
  return data;
}

function deleteLayerPin(id) {
  var sheet = getLayerPinsSheet();
  var allData = sheet.getDataRange().getValues();
  var idCol = allData[0].indexOf('id');
  for (var i = 1; i < allData.length; i++) {
    if (allData[i][idCol] === id) { sheet.deleteRow(i + 1); return; }
  }
}

function updateLayerPin(data) {
  var sheet = getLayerPinsSheet();
  var allData = sheet.getDataRange().getValues();
  var headers = allData[0];
  var idCol = headers.indexOf('id');
  for (var i = 1; i < allData.length; i++) {
    if (allData[i][idCol] === data.id) {
      for (var j = 0; j < headers.length; j++) {
        var key = headers[j];
        if (key !== 'id' && key !== 'created_at' && data[key] !== undefined) sheet.getRange(i + 1, j + 1).setValue(data[key]);
      }
      return data;
    }
  }
  return createLayerPin(data);
}

function importLayerPins(dataArray) {
  var sheet = getLayerPinsSheet();
  var rows = [];
  var now = new Date().toISOString();
  for (var i = 0; i < dataArray.length; i++) {
    var d = dataArray[i];
    var row = LAYER_PINS_HEADERS.map(function(h) {
      if (h === 'id') return d.id || Utilities.getUuid();
      if (h === 'created_at') return d.created_at || now;
      return d[h] || '';
    });
    rows.push(row);
  }
  if (rows.length > 0) {
    var lastRow = sheet.getLastRow();
    sheet.getRange(lastRow + 1, 1, rows.length, LAYER_PINS_HEADERS.length).setValues(rows);
  }
  return { imported: rows.length };
}

function importDailyStats(dataArray) {
  var sheet = getDailyStatsSheet();
  var rows = [];
  for (var i = 0; i < dataArray.length; i++) {
    var d = dataArray[i];
    var row = DAILY_STATS_HEADERS.map(function(h) { return d[h] || (h === 'notes' ? '' : 0); });
    rows.push(row);
  }
  if (rows.length > 0) {
    var lastRow = sheet.getLastRow();
    sheet.getRange(lastRow + 1, 1, rows.length, DAILY_STATS_HEADERS.length).setValues(rows);
  }
  return { imported: rows.length };
}

function getAllProperties() {
  var sheet = getSheet();
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];
  var headers = data[0];
  var idCol = headers.indexOf('id');
  var updatedCol = headers.indexOf('updated_at');
  var dateColumns = ['last_visit_date', 'created_at', 'updated_at', 'flyer_distributed'];
  var dateCols = dateColumns.map(function(h) { return headers.indexOf(h); });
  var tz = Session.getScriptTimeZone();
  var bestRows = {};
  for (var i = 1; i < data.length; i++) {
    var id = data[i][idCol];
    if (!id) continue;
    var u = String(data[i][updatedCol] || '');
    if (!bestRows[id] || u > bestRows[id].u) bestRows[id] = { row: data[i], u: u };
  }
  var results = [];
  var ids = Object.keys(bestRows);
  for (var k = 0; k < ids.length; k++) {
    var row = bestRows[ids[k]].row;
    var obj = {};
    for (var j = 0; j < headers.length; j++) {
      var val = row[j];
      if (dateCols.indexOf(j) !== -1 && val instanceof Date) {
        val = Utilities.formatDate(val, tz, 'yyyy/MM/dd HH:mm:ss');
      }
      obj[headers[j]] = val;
    }
    obj.lat = Number(obj.lat);
    obj.lng = Number(obj.lng);
    obj.visit_count = Number(obj.visit_count) || 0;
    results.push(obj);
  }
  return results;
}

function getPropertyById(id) {
  var all = getAllProperties();
  for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
  return null;
}

function backfillDates() {
  var sheet = getSheet();
  var data = sheet.getDataRange().getValues();
  var headers = data[0];
  var createdCol = headers.indexOf('created_at');
  var updatedCol = headers.indexOf('updated_at');
  var lastVisitCol = headers.indexOf('last_visit_date');
  var now = new Date().toISOString();
  var filled = 0;
  for (var i = 1; i < data.length; i++) {
    var changed = false;
    if (!data[i][createdCol]) {
      sheet.getRange(i + 1, createdCol + 1).setValue(data[i][updatedCol] || now);
      changed = true;
    }
    if (!data[i][lastVisitCol]) {
      sheet.getRange(i + 1, lastVisitCol + 1).setValue(data[i][updatedCol] || data[i][createdCol] || now);
      changed = true;
    }
    if (changed) filled++;
  }
  Logger.log('Backfilled ' + filled + ' rows');
  return filled;
}

function dedupeProperties() {
  var sheet = getSheet();
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return 0;
  var headers = data[0];
  var idCol = headers.indexOf('id');
  var updatedCol = headers.indexOf('updated_at');
  var bestByid = {};
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var id = row[idCol];
    if (!id) continue;
    var u = row[updatedCol] || '';
    if (!bestByid[id] || String(u) > String(bestByid[id].u)) bestByid[id] = { row: row, u: u };
  }
  var keptRows = Object.keys(bestByid).map(function(k) { return bestByid[k].row; });
  sheet.clearContents();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (keptRows.length > 0) sheet.getRange(2, 1, keptRows.length, headers.length).setValues(keptRows);
  var removed = (data.length - 1) - keptRows.length;
  Logger.log('Kept ' + keptRows.length + ' rows, removed ' + removed);
  return removed;
}

function syncLastVisitFromHistory() {
  var propSheet = getSheet();
  var propData = propSheet.getDataRange().getValues();
  if (propData.length <= 1) return 'No properties';
  var propHeaders = propData[0];
  var propIdCol = propHeaders.indexOf('id');
  var lastVisitCol = propHeaders.indexOf('last_visit_date');
  var createdCol = propHeaders.indexOf('created_at');

  var histSheet = getHistorySheet();
  var histData = histSheet.getDataRange().getValues();
  var histHeaders = histData[0];
  var hPidCol = histHeaders.indexOf('property_id');
  var hVisitedCol = histHeaders.indexOf('visited_at');
  var hMemoCol = histHeaders.indexOf('memo');

  var latestByPid = {};
  var earliestByPid = {};
  var tz = Session.getScriptTimeZone();

  for (var i = 1; i < histData.length; i++) {
    var pid = histData[i][hPidCol];
    var visited = histData[i][hVisitedCol];
    var memo = histData[i][hMemoCol] || '';
    if (!pid || !visited) continue;
    var visitedStr = (visited instanceof Date)
      ? Utilities.formatDate(visited, tz, 'yyyy/MM/dd HH:mm:ss')
      : String(visited);
    if (memo !== 'ステータス修正') {
      if (!latestByPid[pid] || visitedStr > latestByPid[pid]) latestByPid[pid] = visitedStr;
      if (!earliestByPid[pid] || visitedStr < earliestByPid[pid]) earliestByPid[pid] = visitedStr;
    }
  }

  var updated = 0;
  for (var i = 1; i < propData.length; i++) {
    var pid = propData[i][propIdCol];
    if (!pid) continue;
    var changed = false;
    if (latestByPid[pid]) {
      propSheet.getRange(i + 1, lastVisitCol + 1).setValue(latestByPid[pid]);
      changed = true;
    }
    if (!propData[i][createdCol] && earliestByPid[pid]) {
      propSheet.getRange(i + 1, createdCol + 1).setValue(earliestByPid[pid]);
      changed = true;
    }
    if (changed) updated++;
  }
  Logger.log('syncLastVisitFromHistory: Updated ' + updated + ' properties');
  return 'Updated ' + updated + ' properties';
}

function dedupeByLocation() {
  var sheet = getSheet();
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return 'No data';
  var headers = data[0];
  var idCol = headers.indexOf('id');
  var latCol = headers.indexOf('lat');
  var lngCol = headers.indexOf('lng');
  var updatedCol = headers.indexOf('updated_at');
  var visitCountCol = headers.indexOf('visit_count');

  var bestByLoc = {};
  var idMapping = {};
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var id = row[idCol];
    if (!id) continue;
    var lat = String(Number(row[latCol]).toFixed(7));
    var lng = String(Number(row[lngCol]).toFixed(7));
    var locKey = lat + '_' + lng;
    var u = String(row[updatedCol] || '');
    if (!bestByLoc[locKey]) {
      bestByLoc[locKey] = { row: row, id: id, u: u, totalVisits: Number(row[visitCountCol]) || 0 };
    } else {
      bestByLoc[locKey].totalVisits += Number(row[visitCountCol]) || 0;
      if (u > bestByLoc[locKey].u) {
        idMapping[bestByLoc[locKey].id] = id;
        bestByLoc[locKey].row = row;
        bestByLoc[locKey].id = id;
        bestByLoc[locKey].u = u;
      } else {
        idMapping[id] = bestByLoc[locKey].id;
      }
    }
  }
  var keptRows = [];
  var locKeys = Object.keys(bestByLoc);
  for (var k = 0; k < locKeys.length; k++) {
    var entry = bestByLoc[locKeys[k]];
    entry.row[visitCountCol] = entry.totalVisits;
    keptRows.push(entry.row);
  }
  sheet.clearContents();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (keptRows.length > 0) sheet.getRange(2, 1, keptRows.length, headers.length).setValues(keptRows);

  var histSheet = getHistorySheet();
  var histData = histSheet.getDataRange().getValues();
  if (histData.length > 1) {
    var histHeaders = histData[0];
    var histPidCol = histHeaders.indexOf('property_id');
    var remapped = 0;
    for (var i = 1; i < histData.length; i++) {
      var oldPid = histData[i][histPidCol];
      if (idMapping[oldPid]) {
        histSheet.getRange(i + 1, histPidCol + 1).setValue(idMapping[oldPid]);
        remapped++;
      }
    }
    Logger.log('Remapped ' + remapped + ' visit_history records');
  }
  var removed = (data.length - 1) - keptRows.length;
  Logger.log('dedupeByLocation: Kept ' + keptRows.length + ', removed ' + removed);
  return 'Kept ' + keptRows.length + ', removed ' + removed;
}

function createProperty(data) {
  var sheet = getSheet();
  var id = data.id || Utilities.getUuid();
  var now = new Date().toISOString();
  var allData = sheet.getDataRange().getValues();
  if (allData.length > 1) {
    var headers = allData[0];
    var idCol = headers.indexOf('id');
    for (var i = 1; i < allData.length; i++) {
      // 同じIDの送り直し（電波が悪くて2回届いた等）は更新扱い。
      // 座標が同じでもIDが違えば別のピンとして作る（以前は既存ピンを上書きし、新しいピンが消えていた）
      if (allData[i][idCol] === id) {
        data.id = id;
        return updateProperty(data);
      }
    }
  }
  var row = HEADERS.map(function(h) {
    if (h === 'id') return id;
    if (h === 'created_at') return data.created_at || now;
    if (h === 'updated_at') return data.updated_at || now;
    if (h === 'visit_count') return Number(data.visit_count) || 0;
    return data[h] || '';
  });
  sheet.appendRow(row);
  data.id = id;
  return data;
}

function updateProperty(data) {
  var sheet = getSheet();
  var allData = sheet.getDataRange().getValues();
  var headers = allData[0];
  var idCol = headers.indexOf('id');
  var protectedIfEmpty = ['last_visit_date', 'created_at', 'status', 'staff', 'name', 'flyer_distributed', 'flyer_name'];
  for (var i = 1; i < allData.length; i++) {
    if (allData[i][idCol] === data.id) {
      for (var j = 0; j < headers.length; j++) {
        var key = headers[j];
        if (key === 'id' || key === 'created_at') continue;
        if (data[key] === undefined) continue;
        if ((data[key] === '' || data[key] === null) &&
            allData[i][j] !== '' && allData[i][j] !== null &&
            protectedIfEmpty.indexOf(key) !== -1) continue;
        sheet.getRange(i + 1, j + 1).setValue(data[key]);
      }
      var updatedAtCol = headers.indexOf('updated_at');
      sheet.getRange(i + 1, updatedAtCol + 1).setValue(new Date().toISOString());
      return data;
    }
  }
  Logger.log('updateProperty: ID not found: ' + data.id);
  return null;
}

function deleteProperty(id) {
  var sheet = getSheet();
  var allData = sheet.getDataRange().getValues();
  var idCol = allData[0].indexOf('id');
  for (var i = 1; i < allData.length; i++) {
    if (allData[i][idCol] === id) { sheet.deleteRow(i + 1); break; }
  }
  getDeletedSheet().appendRow([id, new Date().toISOString()]);
}

function getDeletedSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(DELETED_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(DELETED_SHEET_NAME);
    sheet.getRange(1, 1, 1, DELETED_HEADERS.length).setValues([DELETED_HEADERS]);
  }
  return sheet;
}

function getDeletedIds() {
  var data = getDeletedSheet().getDataRange().getValues();
  var ids = [];
  for (var i = 1; i < data.length; i++) if (data[i][0]) ids.push(String(data[i][0]));
  return ids;
}

function logVisit(data) {
  var sheet = getHistorySheet();
  var id = Utilities.getUuid();
  var now = new Date().toISOString();
  var row = [id, data.property_id || '', data.status || '', data.staff || '', data.visited_at || now, data.memo || ''];
  sheet.appendRow(row);
  return { id: id };
}

function getHistory(propertyId) {
  var sheet = getHistorySheet();
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];
  var headers = data[0];
  var visitedAtCol = headers.indexOf('visited_at');
  var results = [];
  for (var i = 1; i < data.length; i++) {
    var obj = {};
    for (var j = 0; j < headers.length; j++) {
      var val = data[i][j];
      if (j === visitedAtCol && val instanceof Date) {
        val = Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm:ss');
      }
      obj[headers[j]] = val;
    }
    if (!propertyId || obj.property_id === propertyId) results.push(obj);
  }
  return results;
}

function bulkSync(items) {
  var results = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    switch (item.action) {
      case 'create': results.push(createProperty(item.data)); break;
      case 'update': results.push(updateProperty(item.data)); break;
      case 'delete': deleteProperty(item.data.id); results.push({ id: item.data.id, deleted: true }); break;
      case 'log_visit': results.push(logVisit(item.data)); break;
    }
  }
  return results;
}

function bulkImport(dataArray) {
  var sheet = getSheet();
  var rows = [];
  var now = new Date().toISOString();
  for (var i = 0; i < dataArray.length; i++) {
    var data = dataArray[i];
    var id = data.id || Utilities.getUuid();
    var row = HEADERS.map(function(h) {
      if (h === 'id') return id;
      if (h === 'created_at') return data.created_at || now;
      if (h === 'updated_at') return data.updated_at || now;
      if (h === 'visit_count') return Number(data.visit_count) || 0;
      return data[h] || '';
    });
    rows.push(row);
  }
  if (rows.length > 0) {
    var lastRow = sheet.getLastRow();
    sheet.getRange(lastRow + 1, 1, rows.length, HEADERS.length).setValues(rows);
  }
  return { imported: rows.length };
}

// --- Inquiries (問い合わせ) ---

function getInquiriesSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(INQUIRIES_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(INQUIRIES_NAME);
    sheet.getRange(1, 1, 1, INQUIRIES_HEADERS.length).setValues([INQUIRIES_HEADERS]);
  }
  return sheet;
}

function getInquiries() {
  var sheet = getInquiriesSheet();
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];
  var headers = data[0];
  var dateCol = headers.indexOf('date');
  var tz = Session.getScriptTimeZone();
  var results = [];
  for (var i = 1; i < data.length; i++) {
    var obj = {};
    for (var j = 0; j < headers.length; j++) {
      var val = data[i][j];
      if (j === dateCol && val instanceof Date) {
        val = Utilities.formatDate(val, tz, 'yyyy-MM-dd');
      }
      obj[headers[j]] = val;
    }
    obj.count = Number(obj.count) || 0;
    results.push(obj);
  }
  return results;
}

function addInquiry(data) {
  var sheet = getInquiriesSheet();
  var id = data.id || Utilities.getUuid();
  var now = new Date().toISOString();
  var row = [id, data.date || '', Number(data.count) || 1, data.memo || '', now];
  sheet.appendRow(row);
  return { id: id };
}

function deleteInquiry(id) {
  var sheet = getInquiriesSheet();
  var allData = sheet.getDataRange().getValues();
  var idCol = allData[0].indexOf('id');
  for (var i = 1; i < allData.length; i++) {
    if (allData[i][idCol] === id) { sheet.deleteRow(i + 1); return; }
  }
}

function getAnalytics() {
  return { totalHistory: 0 };
}

function getDashboard(dateStr) {
  return { date: dateStr, totalPins: 0 };
}

// 今日の配布リスト（道順の画面が読む）。1回の保存を1行で足し、いちばん下の行を使う。持つのはピンのIDだけ
var PLAN_SHEET_NAME = 'flyer_plan';
var PLAN_HEADERS = ['id','date','title','pin_ids','created_at'];
var PLAN_MAX_PINS = 1300; // 1つのセルに入る長さの上限（5万字）より少なく

function getFlyerPlan() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PLAN_SHEET_NAME);
  if (!sheet || sheet.getLastRow() <= 1) return null; // 読むだけのときはシートを作らない
  var row = sheet.getRange(sheet.getLastRow(), 1, 1, PLAN_HEADERS.length).getValues()[0];
  var date = row[1] instanceof Date ? Utilities.formatDate(row[1], Session.getScriptTimeZone(), 'yyyy-MM-dd') : String(row[1]);
  return { id: String(row[0]), date: date, title: String(row[2]), ids: String(row[3]).split(',').filter(String) };
}

function saveFlyerPlan(data) {
  var ids = (data && data.ids) || [];
  if (!ids.length || ids.length > PLAN_MAX_PINS) throw new Error('ids must be 1-' + PLAN_MAX_PINS);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data.date))) throw new Error('date must be yyyy-MM-dd');
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(PLAN_SHEET_NAME);
  if (!sheet) { sheet = ss.insertSheet(PLAN_SHEET_NAME); sheet.getRange(1, 1, 1, PLAN_HEADERS.length).setValues([PLAN_HEADERS]); }
  var id = Utilities.getUuid();
  sheet.appendRow([id, data.date, String(data.title || '').slice(0, 100), ids.join(','), new Date().toISOString()]);
  return { id: id, count: ids.length };
}

// 朝に計算した配布エリアの候補（flyer_candidates）と、人ごとに選んだ今日のリスト（flyer_picks）。
// どちらも持つのはピンのIDと件数・町名などのまとめだけ。候補は毎回上書き、選んだリストは1人1行
var CAND_SHEET_NAME = 'flyer_candidates';
var CAND_HEADERS = ['computed_at','json'];
var CAND_MAX = 10;
var PICK_SHEET_NAME = 'flyer_picks';
var PICK_HEADERS = ['user','id','date','title','pin_ids','created_at'];

function planSheet(name, headers) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name);
  if (!sheet) { sheet = ss.insertSheet(name); sheet.getRange(1, 1, 1, headers.length).setValues([headers]); }
  return sheet;
}

// 名前や町名が = などで始まると数式になるので、先頭の記号を取る
function cellText(v) { return String(v || '').replace(/^[=+\-@\s]+/, '').slice(0, 100); }

function ymd(v) { return v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : String(v); }
function isoText(v) { return v instanceof Date ? v.toISOString() : String(v); }

function getPicks() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PICK_SHEET_NAME);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, PICK_HEADERS.length).getValues().map(function(r) {
    return { user: String(r[0]), id: String(r[1]), date: ymd(r[2]), title: String(r[3]), ids: String(r[4]).split(',').filter(String), created_at: isoText(r[5]) };
  });
}

// その人の今日のリスト。本人が選んだものと、全員向け（flyer_area.py --save）の新しいほう
function getPlanFor(user) {
  var shared = getFlyerPlan();
  if (!user) return shared;
  var mine = getPicks().filter(function(p) { return p.user === cellText(user); })[0];
  if (!mine) return shared;
  if (shared) {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PLAN_SHEET_NAME);
    if (isoText(sheet.getRange(sheet.getLastRow(), 5, 1, 1).getValues()[0][0]) > mine.created_at) return shared;
  }
  return { id: mine.id, date: mine.date, title: mine.title, ids: mine.ids };
}

function saveFlyerPick(data) {
  var user = cellText(data && data.user);
  var ids = (data && data.ids) || [];
  if (!user) throw new Error('user is required');
  if (!ids.length || ids.length > PLAN_MAX_PINS) throw new Error('ids must be 1-' + PLAN_MAX_PINS);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data.date))) throw new Error('date must be yyyy-MM-dd');
  var sheet = planSheet(PICK_SHEET_NAME, PICK_HEADERS);
  var row = 0;
  for (var i = 2; i <= sheet.getLastRow(); i++) {
    if (String(sheet.getRange(i, 1, 1, 1).getValues()[0][0]) === user) { row = i; break; }
  }
  // 電波が悪くて同じ選択が2回届いても、同じ番号のままにする
  var id = String(data.id || '').slice(0, 64) || Utilities.getUuid();
  var values = [user, id, data.date, cellText(data.title), ids.join(','), new Date().toISOString()];
  sheet.getRange(row || sheet.getLastRow() + 1, 1, 1, PICK_HEADERS.length).setValues([values]);
  return { id: id, count: ids.length };
}

function getFlyerCandidates() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CAND_SHEET_NAME);
  var picks = getPicks();
  if (!sheet || sheet.getLastRow() <= 1) return { computed_at: '', reason: '', candidates: [], picks: picks };
  var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, CAND_HEADERS.length).getValues().filter(function(r) { return r[1]; });
  var reason = '';
  var list = [];
  rows.forEach(function(r) {
    var o = JSON.parse(r[1]);
    if (o.ids) list.push(o); else reason = o.reason || '';
  });
  return { computed_at: rows.length ? isoText(rows[0][0]) : '', reason: reason, candidates: list, picks: picks };
}

function saveFlyerCandidates(data) {
  var list = data && data.candidates;
  if (!Array.isArray(list) || list.length > CAND_MAX) throw new Error('candidates must be 0-' + CAND_MAX);
  if (!data.computed_at || isNaN(Date.parse(data.computed_at))) throw new Error('computed_at is required');
  if (!list.length && !data.reason) throw new Error('reason is required when empty');
  // 先に全部を作って確かめてから書く（途中で失敗しても前の候補が残るように）
  var rows = list.map(function(c) {
    if (!c.ids || !c.ids.length || c.ids.length > PLAN_MAX_PINS) throw new Error('ids must be 1-' + PLAN_MAX_PINS);
    var json = JSON.stringify({ key: String(c.key), title: cellText(c.title), ids: c.ids.map(String), ng: Number(c.ng) || 0, walk_km: Number(c.walk_km) || 0 });
    if (json.length > 49000) throw new Error('candidate is too large');
    return [data.computed_at, json];
  });
  if (!rows.length) rows = [[data.computed_at, JSON.stringify({ reason: cellText(data.reason) })]];
  var sheet = planSheet(CAND_SHEET_NAME, CAND_HEADERS);
  while (rows.length < sheet.getLastRow() - 1) rows.push(['', '']); // 前の残りは空にする
  sheet.getRange(2, 1, rows.length, CAND_HEADERS.length).setValues(rows);
  return { count: list.length };
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
// ---- 現場で「通れない」と付けた道（全員で共有。消さずに removed_at を入れる） ----
var BLOCKED_SHEET_NAME = 'blocked_roads';
var BLOCKED_HEADERS = ['id', 'line', 'user', 'created_at', 'removed_by', 'removed_at'];

function blockedRows() {
  var sheet = planSheet(BLOCKED_SHEET_NAME, BLOCKED_HEADERS);
  var n = sheet.getLastRow();
  return { sheet: sheet, rows: n > 1 ? sheet.getRange(2, 1, n - 1, BLOCKED_HEADERS.length).getValues() : [] };
}

function getBlockedRoads() {
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(BLOCKED_SHEET_NAME)) return [];
  return blockedRows().rows.filter(function(r) { return r[0] && !r[5]; }).map(function(r) {
    return { id: String(r[0]), line: JSON.parse(r[1]), user: String(r[2]), at: isoText(r[3]) };
  });
}

function addBlockedRoad(data) {
  var id = String((data && data.id) || '').slice(0, 64);
  var line = data && data.line;
  if (!id || !Array.isArray(line) || line.length < 4 || line.length > 1000 || line.length % 2 || !line.every(function(v) { return typeof v === 'number' && isFinite(v); })) {
    throw new Error('id and line are required');
  }
  var t = blockedRows();
  if (!t.rows.some(function(r) { return String(r[0]) === id; })) {
    t.sheet.appendRow([id, JSON.stringify(line), cellText(data.user), new Date().toISOString(), '', '']);
  }
  return { id: id };
}

function removeBlockedRoad(data) {
  var t = blockedRows();
  for (var i = 0; i < t.rows.length; i++) {
    if (String(t.rows[i][0]) === String(data && data.id)) {
      t.sheet.getRange(i + 2, 5, 1, 2).setValues([[cellText(data.user), new Date().toISOString()]]);
    }
  }
  return { id: data && data.id };
}
