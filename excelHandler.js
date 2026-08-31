const ExcelJS = require('exceljs');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, 'data');
const SHEET_NAME = 'Lamaran';

const HEADERS = [
  'No', 'Tanggal Apply', 'Platform', 'Posisi', 'Perusahaan',
  'Lokasi', 'Link Loker', 'Status', 'Catatan'
];

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function getFilePath(userId) {
  return path.join(DATA_DIR, `applications_${userId}.xlsx`);
}

// Selalu pakai format dd/mm/yyyy dengan zero-padding, biar konsisten dan gampang
// diparse ulang (misal oleh reminder.js), tidak bergantung ke locale/ICU environment.
function formatDateID(date = new Date()) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

async function getOrCreateWorkbook(userId) {
  const workbook = new ExcelJS.Workbook();
  const filePath = getFilePath(userId);

  if (fs.existsSync(filePath)) {
    await workbook.xlsx.readFile(filePath);
  } else {
    const sheet = workbook.addWorksheet(SHEET_NAME);
    sheet.addRow(HEADERS);
    sheet.getRow(1).font = { bold: true };
    sheet.columns = [
      { width: 5 }, { width: 15 }, { width: 12 }, { width: 25 },
      { width: 25 }, { width: 18 }, { width: 40 }, { width: 12 }, { width: 25 }
    ];
    await workbook.xlsx.writeFile(filePath);
  }
  return workbook;
}

async function addApplication(userId, data) {
  const workbook = await getOrCreateWorkbook(userId);
  const sheet = workbook.getWorksheet(SHEET_NAME);
  const nextNo = sheet.rowCount; 

  sheet.addRow([
    nextNo,
    data.tanggal || formatDateID(),
    data.platform || '-',
    data.posisi || '-',
    data.perusahaan || '-',
    data.lokasi || '-',
    data.link || '-',
    data.status || 'Applied',
    data.catatan || ''
  ]);

  await workbook.xlsx.writeFile(getFilePath(userId));
  return nextNo;
}

async function getAllApplications(userId) {
  const filePath = getFilePath(userId);
  if (!fs.existsSync(filePath)) return [];
  
  const workbook = await getOrCreateWorkbook(userId);
  const sheet = workbook.getWorksheet(SHEET_NAME);
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    rows.push(row.values.slice(1));
  });
  return rows;
}

async function getApplicationByNo(userId, no) {
  const workbook = await getOrCreateWorkbook(userId);
  const sheet = workbook.getWorksheet(SHEET_NAME);
  let found = null;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    if (Number(row.getCell(1).value) === Number(no)) {
      found = { excelRowNumber: rowNumber, values: row.values.slice(1) };
    }
  });
  return found;
}

async function updateField(userId, no, field, newValue) {
  const workbook = await getOrCreateWorkbook(userId);
  const sheet = workbook.getWorksheet(SHEET_NAME);

  let targetRow = null;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    if (Number(row.getCell(1).value) === Number(no)) {
      targetRow = row;
    }
  });

  if (!targetRow) return null;

  const colMap = {
    'Platform': 3,
    'Posisi': 4,
    'Perusahaan': 5,
    'Lokasi': 6,
    'Link': 7,
    'Status': 8,
    'Catatan': 9
  };

  const colIdx = colMap[field];
  if (colIdx) {
    targetRow.getCell(colIdx).value = newValue;
    targetRow.commit();
    await workbook.xlsx.writeFile(getFilePath(userId));
  }

  return {
    posisi: targetRow.getCell(4).value,
    perusahaan: targetRow.getCell(5).value,
    field: field,
    newValue: newValue
  };
}

async function deleteApplication(userId, no) {
  const workbook = await getOrCreateWorkbook(userId);
  const sheet = workbook.getWorksheet(SHEET_NAME);

  let excelRowNumber = null;
  let deletedInfo = null;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    if (Number(row.getCell(1).value) === Number(no)) {
      excelRowNumber = rowNumber;
      deletedInfo = {
        posisi: row.getCell(4).value,
        perusahaan: row.getCell(5).value
      };
    }
  });

  if (!excelRowNumber) return null;

  sheet.spliceRows(excelRowNumber, 1);

  let counter = 1;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    row.getCell(1).value = counter;
    counter++;
  });

  await workbook.xlsx.writeFile(getFilePath(userId));
  return deletedInfo;
}

module.exports = {
  addApplication,
  getAllApplications,
  getApplicationByNo,
  updateField,
  deleteApplication,
  getFilePath,
  formatDateID,
  DATA_DIR
};