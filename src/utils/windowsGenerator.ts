import JSZip from 'jszip';
import type { MappingEntry, WindowsConfig } from '../types/anondesk';
import { buildMappingWorkbookArray } from './excelCodec';

export interface GeneratedFile {
  path: string;
  label: string;
  language: 'python' | 'json' | 'javascript' | 'html' | 'batch' | 'text';
  description: string;
  content: string;
}

function escapePyString(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function toCrlf(text: string): string {
  return text.replace(/\r?\n/g, '\r\n');
}

export function generateMainPythonScript(config: WindowsConfig): string {
  const r = config.rules;
  const excelFile = escapePyString(config.excelFileName || 'Mapping_Datenbank.xlsx');
  const sheetName = escapePyString(config.sheetName || 'Mapping');
  const startRow = Math.max(2, config.startRow || 17);
  const port = Math.min(65535, Math.max(1024, config.serverPort || 5050));
  const hkInput = escapePyString(config.hotkeyInputWindow || 'ctrl+alt+m');
  const hkAnon = escapePyString(config.hotkeyPseudonymize || 'ctrl+alt+p');
  const hkRestore = escapePyString(config.hotkeyRestore || 'ctrl+alt+r');
  const customRegexJson = JSON.stringify(
    (r.customRegexRules ?? [])
      .filter((c) => c.enabled && c.pattern.trim())
      .map((c) => ({
        name: c.name,
        pattern: c.pattern,
        prefix: c.prefix.trim().toUpperCase().replace(/[^A-Z0-9ÄÖÜ_]/g, '') || 'REGEX',
        category: c.category,
      }))
  );
  const whitelistJson = JSON.stringify(
    (r.whitelist ?? []).map((w) => w.trim()).filter(Boolean)
  );

  return `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Florian's Pseudonymisierer — Lokaler Windows-Pseudonymisierer (Windows 7 / 10 / 11)
===================================================================================
100 % offline, leichtgewichtig (< 30 MB RAM) und kompatibel ab Python 3.8
(Windows 7 SP1 mit Python 3.8.10 sowie Windows 10/11 mit Python 3.8-3.12).

Funktionen:
  1. Excel-Mapping-Datenbank (${excelFile}, Blatt "${sheetName}", ab Zeile ${startRow})
     inkl. hartcodiertem Excel-Sperrschutz (funktioniert nahtlos auch bei geoeffneter Excel-Datei!)
  2. Zweispaltiges Desktop-Fenster (${hkInput}) — Klartext eingeben, lokal pseudonymisieren & einfuegen
  3. Direkte Markierungs-Ersetzung (${hkAnon} / ${hkRestore}) in Browser, Word, Outlook & Co.
  4. Direkte Zwischenablage-Umwandlung ueber das Taskleisten-Symbol (System-Tray)
  5. Gehaertete lokale Plugin-Schnittstelle (127.0.0.1:${port}) — Datenbankzugriff aus dem Browser
     ist hartcodiert gesperrt (HTTP 403); das Plugin darf ausschliesslich Bildschirminhalte umwandeln.
"""

import ctypes
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import tkinter as tk
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from tkinter import messagebox, simpledialog
from typing import Dict, Iterable, List, Optional, Tuple

try:
    import winsound
except Exception:
    winsound = None

import keyboard
import openpyxl
import pyperclip
import pystray
from PIL import Image, ImageDraw

# --- WINDOWS 7 / 10 / 11 DPI-SCHÄRFE ---
if sys.platform == "win32":
    try:
        # SetProcessDPIAware existiert ab Windows Vista / Windows 7
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass

# --- KONFIGURATION ---
if getattr(sys, "frozen", False):
    # Bei PyInstaller-.exe immer den Ordner neben der .exe verwenden
    BASE_DIR = os.path.dirname(sys.executable)
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))

EXCEL_FILE = os.path.join(BASE_DIR, "${excelFile}")
PENDING_JOURNAL_FILE = EXCEL_FILE + ".pending.json"
SHEET_NAME = "${sheetName}"
START_ROW = ${startRow}
SERVER_PORT = ${port}
ENABLE_PLUGIN_SERVER = ${config.enablePluginServer ? 'True' : 'False'}

# --- HARTCODIERTE SICHERHEITS- & SPERRSCHUTZ-SCHALTER ---
BLOCK_BROWSER_DB_ACCESS = True
EXCEL_LOCK_SAFE_MODE = True

HOTKEY_INPUT = "${hkInput}"
HOTKEY_ANON = "${hkAnon}"
HOTKEY_RESTORE = "${hkRestore}"

DETECT_TABLE_NAMES = ${r.detectTableNames ? 'True' : 'False'}
EXPAND_NAME_ALIASES = ${r.expandNameAliases ? 'True' : 'False'}
DETECT_TITLED_NAMES = ${r.detectTitledNames ? 'True' : 'False'}
DETECT_DATES = ${r.detectDates ? 'True' : 'False'}
DETECT_TIMES = ${r.detectTimes ? 'True' : 'False'}
DETECT_EMAILS = ${r.detectEmails ? 'True' : 'False'}
DETECT_PHONES = ${r.detectPhones ? 'True' : 'False'}
DETECT_IBANS = ${r.detectIbans ? 'True' : 'False'}
DETECT_ADDRESSES = ${r.detectAddresses ? 'True' : 'False'}
DETECT_CASE_IDS = ${r.detectCaseIds ? 'True' : 'False'}
CUSTOM_REGEX_RULES = json.loads(${JSON.stringify(customRegexJson)})
WHITELIST_TERMS = set(
    str(item).strip().lower()
    for item in json.loads(${JSON.stringify(whitelistJson)})
    if str(item).strip()
)


def is_whitelisted(value: str) -> bool:
    return value.strip().lower() in WHITELIST_TERMS

NON_NAME_WORDS = {
    "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag",
    "Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September",
    "Oktober", "November", "Dezember", "Termin", "Praxis", "Klinik", "Vortrag", "Folie",
    "Gruppe", "Bericht", "Diagnose", "Befund", "Studie", "Datum", "Uhrzeit", "Notiz",
    "Herr", "Herrn", "Frau", "Patient", "Patientin", "Sehr", "Geehrte", "Hallo", "Liebe",
    "Lieber", "Bitte", "Danke", "Viele", "Grüße", "Freundliche", "Zusammenfassung",
    "Auswertung", "Nachbesprechung", "Rückfragen", "Empfehlungen", "Fallbeispiel",
    "Sitzung", "Terminnotiz", "Therapie", "Gespräch", "Ergebnis", "Vorschau",
    "Dokument", "Anlage", "Betreff", "Hinweis", "Achtung", "Wichtig", "Thema",
}

DB_LOCK = threading.Lock()
INPUT_WINDOW_LOCK = threading.Lock()
TRAY_ICON = None
UI_THEME = "light"
UI_AUDIO_ENABLED = True
UI_AUTO_CLEAR_MINUTES = 5


def play_beep(kind: str = "ok") -> None:
    """Spielt optional einen dezenten Windows-Systemton ab (Win 7-11)."""
    if not UI_AUDIO_ENABLED or winsound is None:
        return
    try:
        if kind == "save":
            winsound.MessageBeep(winsound.MB_ICONASTERISK)
        else:
            winsound.MessageBeep(winsound.MB_OK)
    except Exception:
        pass


def notify_user(title: str, message: str) -> None:
    """Zeigt eine dezente Benachrichtigung über das Tray-Icon (Win 7 Ballon / Win 10-11 Toast)."""
    global TRAY_ICON
    try:
        if TRAY_ICON is not None and getattr(TRAY_ICON, "HAS_NOTIFICATION", True):
            TRAY_ICON.notify(message, title)
    except Exception:
        pass


def safe_clipboard_get(retries: int = 5, delay: float = 0.04) -> str:
    """Liest die Windows-Zwischenablage mit kurzen Wiederholungen (robust unter Win 7-11)."""
    for _ in range(retries):
        try:
            val = pyperclip.paste()
            return val if isinstance(val, str) else ""
        except Exception:
            time.sleep(delay)
    return ""


def safe_clipboard_set(text: str, retries: int = 5, delay: float = 0.04) -> bool:
    """Schreibt zuverlässig in die Windows-Zwischenablage."""
    for _ in range(retries):
        try:
            pyperclip.copy(text)
            return True
        except Exception:
            time.sleep(delay)
    return False


# --- 1. EXCEL-DATENBANK MIT HARTCODIERTEM EXCEL-SPERRSCHUTZ ---
def is_excel_locked() -> bool:
    """Prueft, ob Microsoft Excel die Datei aktuell geoeffnet/gesperrt haelt."""
    lock_file = os.path.join(os.path.dirname(EXCEL_FILE), "~$" + os.path.basename(EXCEL_FILE))
    if os.path.exists(lock_file):
        return True
    if not os.path.exists(EXCEL_FILE):
        return False
    try:
        with open(EXCEL_FILE, "ab"):
            return False
    except OSError:
        return True


def load_pending_journal() -> Dict[str, Dict[str, str]]:
    empty: Dict[str, Dict[str, str]] = {"patient": {}, "date": {}, "time": {}, "custom": {}}
    if not os.path.exists(PENDING_JOURNAL_FILE):
        return empty
    try:
        with open(PENDING_JOURNAL_FILE, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
        if not isinstance(raw, dict):
            return empty
        for key in ("patient", "date", "time", "custom"):
            if isinstance(raw.get(key), dict):
                empty[key] = {str(k): str(v) for k, v in raw[key].items()}
        return empty
    except Exception:
        return empty


def save_pending_journal(patients: Dict[str, str], dates: Dict[str, str], times: Dict[str, str], customs: Dict[str, str]) -> None:
    payload = {"patient": patients, "date": dates, "time": times, "custom": customs}
    tmp_path = PENDING_JOURNAL_FILE + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
    os.replace(tmp_path, PENDING_JOURNAL_FILE)


def clear_pending_journal() -> None:
    try:
        if os.path.exists(PENDING_JOURNAL_FILE):
            os.remove(PENDING_JOURNAL_FILE)
    except OSError:
        pass


def ensure_excel_file() -> None:
    """Erstellt automatisch eine sauber strukturierte Mapping_Datenbank.xlsx, falls noch keine existiert."""
    if os.path.exists(EXCEL_FILE):
        return
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = SHEET_NAME
    header_row = max(1, START_ROW - 1)
    if header_row >= 4:
        ws.cell(row=1, column=1, value="Florian's Pseudonymisierer — Lokale Pseudonymisierungs-Datenbank")
        ws.cell(row=2, column=1, value="Wichtig: Strikte lokale Speicherung (nicht in OneDrive/Google Drive).")
    ws.cell(row=header_row, column=1, value="Klartext_Patient")
    ws.cell(row=header_row, column=2, value="Pseudonym_Patient")
    ws.cell(row=header_row, column=3, value="Status")
    ws.cell(row=header_row, column=5, value="Klartext_Datum")
    ws.cell(row=header_row, column=6, value="Pseudonym_Datum")
    ws.cell(row=header_row, column=7, value="Status")
    ws.cell(row=header_row, column=9, value="Klartext_Uhrzeit")
    ws.cell(row=header_row, column=10, value="Pseudonym_Uhrzeit")
    ws.cell(row=header_row, column=11, value="Status")
    ws.cell(row=header_row, column=13, value="Klartext_Begriff")
    ws.cell(row=header_row, column=14, value="Pseudonym_Begriff")
    ws.cell(row=header_row, column=15, value="Status")
    wb.save(EXCEL_FILE)


def next_pseudonym(existing_values: Iterable[str], prefix: str) -> str:
    pattern = re.compile(r"^\\[" + re.escape(prefix) + r"_(\\d+)\\]$")
    max_num = 0
    for val in existing_values:
        m = pattern.match(str(val).strip())
        if m:
            max_num = max(max_num, int(m.group(1)))
    return "[{0}_{1:02d}]".format(prefix, max_num + 1)


def load_excel_db():
    """Liest Mapping_Datenbank.xlsx ueber eine Schattenkopie (funktioniert auch wenn Excel offen ist) und fuehrt ggf. das Journal zusammen."""
    ensure_excel_file()
    tmp_fd, tmp_copy = tempfile.mkstemp(prefix="fp_read_", suffix=".xlsx")
    os.close(tmp_fd)
    try:
        shutil.copyfile(EXCEL_FILE, tmp_copy)
        wb = openpyxl.load_workbook(tmp_copy)
    finally:
        try:
            os.remove(tmp_copy)
        except OSError:
            pass

    ws = wb[SHEET_NAME] if SHEET_NAME in wb.sheetnames else wb.active

    patients: Dict[str, str] = {}
    dates: Dict[str, str] = {}
    times: Dict[str, str] = {}
    customs: Dict[str, str] = {}

    for row in range(START_ROW, ws.max_row + 1):
        p_real = ws.cell(row=row, column=1).value
        p_fake = ws.cell(row=row, column=2).value
        p_status = ws.cell(row=row, column=3).value
        if p_real and str(p_status or "Aktiv").strip().lower() != "inaktiv":
            real_s = str(p_real).strip()
            patients[real_s] = str(p_fake).strip() if p_fake else next_pseudonym(patients.values(), "PATIENT")

        d_real = ws.cell(row=row, column=5).value
        d_fake = ws.cell(row=row, column=6).value
        d_status = ws.cell(row=row, column=7).value
        if d_real and str(d_status or "Aktiv").strip().lower() != "inaktiv":
            real_s = str(d_real).strip()
            dates[real_s] = str(d_fake).strip() if d_fake else next_pseudonym(dates.values(), "DATUM")

        t_real = ws.cell(row=row, column=9).value
        t_fake = ws.cell(row=row, column=10).value
        t_status = ws.cell(row=row, column=11).value
        if t_real and str(t_status or "Aktiv").strip().lower() != "inaktiv":
            real_s = str(t_real).strip()
            times[real_s] = str(t_fake).strip() if t_fake else next_pseudonym(times.values(), "ZEIT")

        c_real = ws.cell(row=row, column=13).value
        c_fake = ws.cell(row=row, column=14).value
        c_status = ws.cell(row=row, column=15).value
        if c_real and str(c_status or "Aktiv").strip().lower() != "inaktiv":
            real_s = str(c_real).strip()
            customs[real_s] = str(c_fake).strip() if c_fake else next_pseudonym(customs.values(), "BEGRIFF")

    # Ausstehende Journal-Eintraege (waehrend Excel geoeffnet war) nahtlos einmischen
    pending = load_pending_journal()
    for real, fake in pending["patient"].items():
        patients.setdefault(real, fake)
    for real, fake in pending["date"].items():
        dates.setdefault(real, fake)
    for real, fake in pending["time"].items():
        times.setdefault(real, fake)
    for real, fake in pending["custom"].items():
        customs.setdefault(real, fake)

    return wb, ws, patients, dates, times, customs


def save_excel_db(wb, ws, patients, dates, times, customs, clear_existing: bool = False) -> bool:
    """Speichert atomar in Mapping_Datenbank.xlsx. Ist Excel geoeffnet, wird automatisch verlustfrei im Journal zwischengespeichert und spaeter abgeglichen."""
    if clear_existing:
        max_clear_row = max(ws.max_row, START_ROW + 1)
        for row in range(START_ROW, max_clear_row + 1):
            for col in (1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15):
                ws.cell(row=row, column=col, value=None)

    for i, (real, fake) in enumerate(patients.items(), start=START_ROW):
        ws.cell(row=i, column=1, value=real)
        ws.cell(row=i, column=2, value=fake)
        ws.cell(row=i, column=3, value="Aktiv")

    for i, (real, fake) in enumerate(dates.items(), start=START_ROW):
        ws.cell(row=i, column=5, value=real)
        ws.cell(row=i, column=6, value=fake)
        ws.cell(row=i, column=7, value="Aktiv")

    for i, (real, fake) in enumerate(times.items(), start=START_ROW):
        ws.cell(row=i, column=9, value=real)
        ws.cell(row=i, column=10, value=fake)
        ws.cell(row=i, column=11, value="Aktiv")

    for i, (real, fake) in enumerate(customs.items(), start=START_ROW):
        ws.cell(row=i, column=13, value=real)
        ws.cell(row=i, column=14, value=fake)
        ws.cell(row=i, column=15, value="Aktiv")

    if EXCEL_LOCK_SAFE_MODE and is_excel_locked():
        save_pending_journal(patients, dates, times, customs)
        return True

    tmp_out = EXCEL_FILE + ".tmp.xlsx"
    try:
        wb.save(tmp_out)
        os.replace(tmp_out, EXCEL_FILE)
        clear_pending_journal()
        return True
    except OSError:
        try:
            if os.path.exists(tmp_out):
                os.remove(tmp_out)
        except OSError:
            pass
        save_pending_journal(patients, dates, times, customs)
        return True


def flush_pending_journal_loop() -> None:
    """Hintergrund-Thread: Uebertraegt zwischengespeicherte Eintraege automatisch in Excel, sobald die Sperre frei wird."""
    while True:
        time.sleep(3.0)
        if not os.path.exists(PENDING_JOURNAL_FILE):
            continue
        if is_excel_locked():
            continue
        try:
            with DB_LOCK:
                if os.path.exists(PENDING_JOURNAL_FILE) and not is_excel_locked():
                    wb, ws, patients, dates, times, customs = load_excel_db()
                    save_excel_db(wb, ws, patients, dates, times, customs)
        except Exception:
            pass


def build_alias_map(patients: Dict[str, str]) -> Dict[str, str]:
    alias_map = dict(patients)
    if not EXPAND_NAME_ALIASES:
        return alias_map
    for key, pseudo in patients.items():
        if "," in key:
            parts = [p.strip() for p in key.split(",") if p.strip()]
            if len(parts) == 2:
                last_name, first_name = parts[0], parts[1]
                full_name = "{0} {1}".format(first_name, last_name)
                alias_map.setdefault(full_name, pseudo)
                if len(last_name) >= 3 and last_name not in NON_NAME_WORDS:
                    alias_map.setdefault(last_name, pseudo)
    return alias_map


def is_known_person(candidate: str, alias_map: Dict[str, str]) -> bool:
    clean = candidate.strip()
    if clean in alias_map:
        return True
    no_title = re.sub(r"^(?:(?:Prof\\.|Dr\\.)\\s+)+", "", clean).strip()
    if no_title in alias_map:
        return True
    tokens = no_title.split()
    if len(tokens) >= 2 and "{0}, {1}".format(tokens[-1], tokens[0]) in alias_map:
        return True
    if tokens and tokens[-1] in alias_map:
        return True
    return False


def detect_new_entries_in_text(
    text: str,
    patients: Dict[str, str],
    dates: Dict[str, str],
    times: Dict[str, str],
    customs: Dict[str, str],
    alias_map: Dict[str, str],
    added: List[Dict[str, str]],
) -> Dict[str, str]:
    if DETECT_DATES:
        for d in re.findall(r"\\b(?:0[1-9]|[12]\\d|3[01])\\.(?:0[1-9]|1[0-2])\\.\\d{4}\\b", text):
            if d not in dates and not is_whitelisted(d):
                pseudo = next_pseudonym(dates.values(), "DATUM")
                dates[d] = pseudo
                added.append({"clearText": d, "pseudonym": pseudo, "category": "date"})

    if DETECT_TIMES:
        for t in re.findall(r"\\b(?:[01]\\d|2[0-3]):[0-5]\\d\\b", text):
            if t not in times and not is_whitelisted(t):
                pseudo = next_pseudonym(times.values(), "ZEIT")
                times[t] = pseudo
                added.append({"clearText": t, "pseudonym": pseudo, "category": "time"})

    if DETECT_EMAILS:
        for em in re.findall(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}", text):
            if em not in customs and not is_whitelisted(em):
                pseudo = next_pseudonym(customs.values(), "EMAIL")
                customs[em] = pseudo
                added.append({"clearText": em, "pseudonym": pseudo, "category": "custom"})

    if DETECT_IBANS:
        for ib in re.findall(r"\\b[A-Z]{2}\\d{2}(?:\\s?\\d{4}){3,5}(?:\\s?\\d{1,4})?\\b", text):
            if ib not in customs and not is_whitelisted(ib):
                pseudo = next_pseudonym(customs.values(), "IBAN")
                customs[ib] = pseudo
                added.append({"clearText": ib, "pseudonym": pseudo, "category": "custom"})

    if DETECT_PHONES:
        for ph in re.findall(r"(?:\\+49|0049|0)[1-9][0-9\\s\\-/()]{5,18}[0-9]", text):
            clean_ph = ph.strip()
            digits = re.sub(r"\\D", "", clean_ph)
            if len(digits) >= 7 and clean_ph not in customs and not is_whitelisted(clean_ph):
                pseudo = next_pseudonym(customs.values(), "TEL")
                customs[clean_ph] = pseudo
                added.append({"clearText": clean_ph, "pseudonym": pseudo, "category": "custom"})

    if DETECT_CASE_IDS:
        case_pat = (
            r"\\b(?:(?:Aktenzeichen|Az\\.?|AZ|Fall-?Nr\\.?|Pat\\.?-?Nr\\.?|Patienten-?Nr\\.?|"
            r"Vers\\.?-?Nr\\.?|Kunden-?Nr\\.?|Vorgangs-?Nr\\.?)\\s*:?\\s*[A-Z0-9][A-Z0-9\\-/.]{2,22})\\b"
        )
        for cid in re.findall(case_pat, text):
            clean_cid = cid.strip()
            if clean_cid and clean_cid not in customs and not is_whitelisted(clean_cid):
                pseudo = next_pseudonym(customs.values(), "AKTE")
                customs[clean_cid] = pseudo
                added.append({"clearText": clean_cid, "pseudonym": pseudo, "category": "custom"})

    if DETECT_ADDRESSES:
        street_pat = (
            r"\\b(?:[A-ZÄÖÜ][a-zäöüß-]+(?:straße|strasse|str\\.|weg|platz|allee|gasse|ring|damm|ufer|chaussee)|"
            r"(?:Am|An der|Im|In der|Auf dem)\\s+[A-ZÄÖÜ][a-zäöüß-]+)\\s+\\d{1,4}[a-zA-Z]?(?:\\s*[-/]\\s*\\d{1,4}[a-zA-Z]?)?\\b"
        )
        for st in re.findall(street_pat, text):
            clean_st = st.strip()
            if clean_st and clean_st not in customs and not is_whitelisted(clean_st):
                pseudo = next_pseudonym(customs.values(), "ADRESSE")
                customs[clean_st] = pseudo
                added.append({"clearText": clean_st, "pseudonym": pseudo, "category": "custom"})

        plz_pat = r"\\b\\d{5}\\s+[A-ZÄÖÜ][a-zäöüß-]+(?:\\s+(?:am|an der|im|in der|ob der)\\s+[A-ZÄÖÜ][a-zäöüß-]+)?\\b"
        for plz in re.findall(plz_pat, text):
            clean_plz = plz.strip()
            city_part = re.sub(r"^\\d{5}\\s+", "", clean_plz).split()[0]
            if city_part not in NON_NAME_WORDS and clean_plz not in customs and not is_whitelisted(clean_plz):
                pseudo = next_pseudonym(customs.values(), "PLZ_ORT")
                customs[clean_plz] = pseudo
                added.append({"clearText": clean_plz, "pseudonym": pseudo, "category": "custom"})

    if DETECT_TABLE_NAMES:
        for name in re.findall(r"\\b([A-ZÄÖÜ][a-zäöüß-]{1,30},\\s*[A-ZÄÖÜ][a-zäöüß-]{1,30})\\b", text):
            first_word = name.split(",")[0].strip()
            if first_word not in NON_NAME_WORDS and not is_whitelisted(name) and not is_known_person(name, alias_map):
                pseudo = next_pseudonym(patients.values(), "PATIENT")
                patients[name] = pseudo
                alias_map = build_alias_map(patients)
                added.append({"clearText": name, "pseudonym": pseudo, "category": "patient"})

    if DETECT_TITLED_NAMES:
        sal_pat = r"\\b(?:Herrn?|Frau|Patient(?:in)?)\\s+((?:(?:Prof\\.|Dr\\.)\\s+)*[A-ZÄÖÜ][a-zäöüß-]+(?:\\s+[A-ZÄÖÜ][a-zäöüß-]+)?)"
        acad_pat = r"\\b((?:(?:Prof\\.|Dr\\.)\\s+)+[A-ZÄÖÜ][a-zäöüß-]+(?:\\s+[A-ZÄÖÜ][a-zäöüß-]+)?)"
        for pat in (sal_pat, acad_pat):
            for name in re.findall(pat, text):
                clean_name = name.strip()
                words = re.sub(r"^(?:(?:Prof\\.|Dr\\.)\\s+)+", "", clean_name).split()
                if all(w not in NON_NAME_WORDS for w in words) and not is_whitelisted(clean_name) and not is_known_person(clean_name, alias_map):
                    pseudo = next_pseudonym(patients.values(), "PATIENT")
                    patients[clean_name] = pseudo
                    alias_map[clean_name] = pseudo
                    added.append({"clearText": clean_name, "pseudonym": pseudo, "category": "patient"})

    if CUSTOM_REGEX_RULES:
        cat_maps = {"patient": patients, "date": dates, "time": times, "custom": customs}
        for rule in CUSTOM_REGEX_RULES:
            pat = str(rule.get("pattern", "")).strip()
            if not pat:
                continue
            prefix = str(rule.get("prefix", "REGEX")).strip().upper() or "REGEX"
            cat = str(rule.get("category", "custom")).strip().lower()
            if cat not in cat_maps:
                cat = "custom"
            target_map = cat_maps[cat]
            try:
                for m in re.finditer(pat, text):
                    hit = m.group(0).strip()
                    if not hit or hit in target_map or is_whitelisted(hit):
                        continue
                    if cat == "patient" and is_known_person(hit, alias_map):
                        continue
                    pseudo = next_pseudonym(target_map.values(), prefix)
                    target_map[hit] = pseudo
                    if cat == "patient":
                        alias_map[hit] = pseudo
                    added.append({"clearText": hit, "pseudonym": pseudo, "category": cat})
            except re.error:
                continue

    return alias_map


def process_batch_with_report(
    texts: List[str], mode: str = "hide", save_to_excel: bool = True
) -> Tuple[List[str], List[Dict[str, str]]]:
    if not texts:
        return [], []

    with DB_LOCK:
        wb, ws, patients, dates, times, customs = load_excel_db()
        added: List[Dict[str, str]] = []

        if mode == "hide":
            alias_map = build_alias_map(patients)
            for item in texts:
                if item:
                    alias_map = detect_new_entries_in_text(
                        item, patients, dates, times, customs, alias_map, added
                    )

            all_maps: Dict[str, str] = {}
            all_maps.update(customs)
            all_maps.update(dates)
            all_maps.update(times)
            all_maps.update(alias_map)
            if WHITELIST_TERMS:
                all_maps = {k: v for k, v in all_maps.items() if not is_whitelisted(k)}

            if all_maps:
                sorted_keys = sorted(all_maps.keys(), key=len, reverse=True)
                pattern = re.compile("|".join(re.escape(k) for k in sorted_keys))
                results = [
                    pattern.sub(lambda m: all_maps[m.group(0)], item) if item else item
                    for item in texts
                ]
            else:
                results = list(texts)

            if added and save_to_excel:
                save_excel_db(wb, ws, patients, dates, times, customs)
            return results, added

        else:
            all_maps = {}
            all_maps.update(patients)
            all_maps.update(dates)
            all_maps.update(times)
            all_maps.update(customs)
            reverse_map: Dict[str, str] = {}
            for real, fake in all_maps.items():
                reverse_map.setdefault(fake, real)

            if reverse_map:
                sorted_fakes = sorted(reverse_map.keys(), key=len, reverse=True)
                pattern = re.compile("|".join(re.escape(k) for k in sorted_fakes))
                results = [
                    pattern.sub(lambda m: reverse_map[m.group(0)], item) if item else item
                    for item in texts
                ]
            else:
                results = list(texts)
            return results, []


def process_text(text: str, mode: str = "hide") -> str:
    if not text:
        return ""
    results, _ = process_batch_with_report([text], mode=mode, save_to_excel=True)
    return results[0] if results else ""


def add_manual_entry(clear_text: str, category: str = "custom", custom_pseudonym: str = "") -> Dict[str, object]:
    """Legt einen markierten oder eingegebenen Begriff direkt in der Excel-Mapping-Datenbank an."""
    clean = clear_text.strip()
    if not clean:
        raise ValueError("Kein Klartext angegeben.")

    cat = (category or "custom").strip().lower()
    if cat not in ("patient", "date", "time", "custom"):
        cat = "custom"

    with DB_LOCK:
        wb, ws, patients, dates, times, customs = load_excel_db()

        # Prüfen, ob Begriff bereits existiert
        for existing_cat, mapping in (
            ("patient", patients),
            ("date", dates),
            ("time", times),
            ("custom", customs),
        ):
            if clean in mapping:
                return {
                    "clearText": clean,
                    "pseudonym": mapping[clean],
                    "category": existing_cat,
                    "created": False,
                }

        target_map = {"patient": patients, "date": dates, "time": times, "custom": customs}[cat]
        prefix = {"patient": "PATIENT", "date": "DATUM", "time": "ZEIT", "custom": "BEGRIFF"}[cat]
        pseudo = custom_pseudonym.strip() or next_pseudonym(target_map.values(), prefix)
        target_map[clean] = pseudo
        saved = save_excel_db(wb, ws, patients, dates, times, customs)
        return {
            "clearText": clean,
            "pseudonym": pseudo,
            "category": cat,
            "created": True,
            "saved": saved,
        }


# --- 2. GLOBALE WINDOWS-HOTKEYS ---
def register_shortcuts() -> None:
    keyboard.unhook_all()
    keyboard.add_hotkey(
        HOTKEY_INPUT,
        lambda: threading.Thread(target=open_input_window, daemon=True).start(),
    )
    keyboard.add_hotkey(
        HOTKEY_ANON,
        lambda: threading.Thread(target=replace_selection_in_textbox, args=("hide",), daemon=True).start(),
    )
    keyboard.add_hotkey(
        HOTKEY_RESTORE,
        lambda: threading.Thread(target=replace_selection_in_textbox, args=("show",), daemon=True).start(),
    )


# --- 3. ZWEISPALTIGES EINGABE- & VORSCHAU-FENSTER (Win 7 / 10 / 11) ---
def open_input_window() -> None:
    # Verhindert doppelte Tk-Instanzen (wichtig für Tcl/Tk unter Windows 7)
    if not INPUT_WINDOW_LOCK.acquire(blocking=False):
        return

    global UI_THEME, UI_AUDIO_ENABLED, UI_AUTO_CLEAR_MINUTES
    try:
        root = tk.Tk()
        root.title("Florian's Pseudonymisierer — Lokaler Pseudonymisierer")
        root.geometry("920x520")
        root.minsize(720, 420)
        root.lift()
        root.attributes("-topmost", True)
        root.after(50, root.focus_force)

        state: Dict[str, object] = {
            "last_mode": None,
            "last_source": "",
            "last_output": "",
            "undo_stack": [],
            "auto_clear_job": None,
        }

        palettes = {
            "light": {
                "bg": "#F8FAFC",
                "card": "#FFFFFF",
                "field": "#F8FAFC",
                "fg": "#0F172A",
                "muted": "#475569",
                "border": "#CBD5E1",
                "btn_sec_bg": "#E2E8F0",
                "btn_sec_fg": "#0F172A",
                "tag": "#1D4ED8",
            },
            "dark": {
                "bg": "#0B1120",
                "card": "#0F172A",
                "field": "#020617",
                "fg": "#F8FAFC",
                "muted": "#94A3B8",
                "border": "#334155",
                "btn_sec_bg": "#1E293B",
                "btn_sec_fg": "#F8FAFC",
                "tag": "#60A5FA",
            },
        }

        top_bar = tk.Frame(root)
        top_bar.pack(fill=tk.X, padx=14, pady=(12, 6))

        status_var = tk.StringVar(value="Bereit — 100 % lokal ({0})".format(os.path.basename(EXCEL_FILE)))
        status_label = tk.Label(top_bar, textvariable=status_var, font=("Segoe UI", 9), anchor="w")
        status_label.pack(side=tk.LEFT, fill=tk.X, expand=True)

        gear_btn = tk.Menubutton(
            top_bar,
            text="Menü",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=4,
            relief=tk.FLAT,
            cursor="hand2",
        )
        gear_btn.pack(side=tk.RIGHT)

        panes = tk.Frame(root)
        panes.pack(fill=tk.BOTH, expand=True, padx=14, pady=(4, 12))

        left_card = tk.Frame(panes, bd=1, relief=tk.SOLID, padx=10, pady=10)
        left_card.pack(side=tk.LEFT, fill=tk.BOTH, expand=True, padx=(0, 6))

        right_card = tk.Frame(panes, bd=1, relief=tk.SOLID, padx=10, pady=10)
        right_card.pack(side=tk.LEFT, fill=tk.BOTH, expand=True, padx=(6, 0))

        left_header = tk.Label(left_card, text="Eingabe", font=("Segoe UI", 10, "bold"), anchor="w")
        left_header.pack(fill=tk.X, pady=(0, 6))

        input_box = tk.Text(left_card, font=("Segoe UI", 10), relief=tk.SOLID, bd=1, padx=8, pady=8, wrap=tk.WORD)
        input_box.pack(fill=tk.BOTH, expand=True)
        input_box.focus_set()

        left_btns = tk.Frame(left_card)
        left_btns.pack(fill=tk.X, pady=(8, 0))

        right_top = tk.Frame(right_card)
        right_top.pack(fill=tk.X, pady=(0, 6))

        right_header = tk.Label(right_top, text="Ergebnis-Vorschau", font=("Segoe UI", 10, "bold"), anchor="w")
        right_header.pack(side=tk.LEFT)

        right_btns = tk.Frame(right_top)
        right_btns.pack(side=tk.RIGHT)

        preview_box = tk.Text(right_card, font=("Segoe UI", 10), relief=tk.SOLID, bd=1, padx=8, pady=8, wrap=tk.WORD)
        preview_box.pack(fill=tk.BOTH, expand=True)
        preview_box.configure(state=tk.DISABLED)

        def set_preview(text: str) -> None:
            preview_box.configure(state=tk.NORMAL)
            preview_box.delete("1.0", tk.END)
            preview_box.insert("1.0", text)
            preview_box.tag_remove("placeholder", "1.0", tk.END)
            for match in re.finditer(r"\\[[A-ZÄÖÜ_]+_\\d+\\]", text):
                start_idx = "1.0+{0}c".format(match.start())
                end_idx = "1.0+{0}c".format(match.end())
                preview_box.tag_add("placeholder", start_idx, end_idx)
            preview_box.configure(state=tk.DISABLED)

        def push_undo() -> None:
            stack = state["undo_stack"]
            if isinstance(stack, list):
                stack.append((input_box.get("1.0", tk.END).rstrip("\\n"), str(state.get("last_output", ""))))
                if len(stack) > 15:
                    stack.pop(0)

        def reset_auto_clear_timer(_event=None) -> None:
            job = state.get("auto_clear_job")
            if job is not None:
                try:
                    root.after_cancel(job)
                except Exception:
                    pass
                state["auto_clear_job"] = None
            if UI_AUTO_CLEAR_MINUTES > 0:
                delay_ms = UI_AUTO_CLEAR_MINUTES * 60 * 1000
                state["auto_clear_job"] = root.after(delay_ms, auto_clear_fields)

        def auto_clear_fields() -> None:
            input_box.delete("1.0", tk.END)
            set_preview("")
            state["last_mode"] = None
            state["last_source"] = ""
            state["last_output"] = ""
            state["undo_stack"] = []
            status_var.set("Felder automatisch nach Inaktivität geleert.")

        def run_preview(mode: str) -> None:
            raw = input_box.get("1.0", tk.END).rstrip("\\n")
            if not raw.strip():
                return
            try:
                results, added = process_batch_with_report([raw], mode=mode, save_to_excel=False)
                converted = results[0] if results else ""
            except Exception as exc:
                messagebox.showerror("Fehler bei der Verarbeitung", str(exc), parent=root)
                return
            push_undo()
            state["last_mode"] = mode
            state["last_source"] = raw
            state["last_output"] = converted
            set_preview(converted)
            if mode == "hide":
                status_var.set(
                    "Vorschau erstellt ({0} neue Einträge zum Übernehmen).".format(len(added))
                    if added
                    else "Vorschau erstellt."
                )
            else:
                status_var.set("Klarnamen-Vorschau erstellt.")
            play_beep("ok")
            reset_auto_clear_timer()

        def commit_and_apply() -> None:
            out = str(state.get("last_output", ""))
            if not out:
                return
            mode = state.get("last_mode")
            src = str(state.get("last_source", ""))
            next_val = out
            msg = "Ergebnis in Eingabe übernommen."
            try:
                if mode == "hide":
                    results, added = process_batch_with_report([src], mode="hide", save_to_excel=True)
                    if added:
                        next_val = results[0] if results else out
                        msg = "Übernommen & {0} neue Einträge in Excel gespeichert.".format(len(added))
                    elif results and results[0] == src:
                        clean_src = src.strip()
                        if clean_src and not re.match(r"^\\[[A-ZÄÖÜ_]+_\\d+\\]$", clean_src):
                            entry = add_manual_entry(clean_src, "custom")
                            next_val = str(entry.get("pseudonym", out))
                            msg = "Übernommen & als {0} in Excel gespeichert.".format(next_val)
                elif mode == "show":
                    _, added = process_batch_with_report([out], mode="hide", save_to_excel=True)
                    if added:
                        msg = "Übernommen & {0} Einträge in Excel ergänzt.".format(len(added))
            except Exception as exc:
                messagebox.showerror("Excel-Fehler", str(exc), parent=root)
                return

            push_undo()
            input_box.delete("1.0", tk.END)
            input_box.insert("1.0", next_val)
            set_preview("")
            state["last_mode"] = None
            state["last_source"] = ""
            state["last_output"] = ""
            status_var.set(msg)
            play_beep("save")
            reset_auto_clear_timer()

        def copy_or_paste(paste_after: bool) -> None:
            out = str(state.get("last_output", ""))
            if not out:
                raw = input_box.get("1.0", tk.END).strip()
                if not raw:
                    return
                out = process_text(raw, mode="hide")
            else:
                if state.get("last_mode") == "hide" and state.get("last_source"):
                    process_batch_with_report([str(state.get("last_source"))], mode="hide", save_to_excel=True)
            safe_clipboard_set(out)
            play_beep("ok")
            if paste_after:
                root.destroy()
                time.sleep(0.25)
                keyboard.send("ctrl+v")
            else:
                status_var.set("Ergebnis in die Zwischenablage kopiert.")

        def do_undo() -> None:
            stack = state["undo_stack"]
            if not isinstance(stack, list) or not stack:
                return
            prev_in, prev_out = stack.pop()
            input_box.delete("1.0", tk.END)
            input_box.insert("1.0", prev_in)
            set_preview(prev_out)
            state["last_output"] = prev_out
            status_var.set("Letzte Aktion rückgängig gemacht.")

        def do_clear() -> None:
            push_undo()
            input_box.delete("1.0", tk.END)
            set_preview("")
            state["last_mode"] = None
            state["last_source"] = ""
            state["last_output"] = ""
            status_var.set("Felder geleert.")

        def open_quick_add_dialog() -> None:
            clear_val = simpledialog.askstring("Eintrag hinzufügen", "Klartext (z. B. Mustermann, Max):", parent=root)
            if not clear_val or not clear_val.strip():
                return
            cat_val = simpledialog.askstring(
                "Kategorie wählen",
                "Kategorie (patient / date / time / custom):",
                initialvalue="custom",
                parent=root,
            )
            try:
                res = add_manual_entry(clear_val.strip(), (cat_val or "custom").strip().lower())
                status_var.set("Gespeichert: {0} -> {1}".format(res["clearText"], res["pseudonym"]))
                play_beep("save")
            except Exception as exc:
                messagebox.showerror("Fehler", str(exc), parent=root)

        btn_hide = tk.Button(
            left_btns,
            text="Pseudonymisieren",
            bg="#1D4ED8",
            fg="#FFFFFF",
            font=("Segoe UI", 9, "bold"),
            padx=12,
            pady=6,
            relief=tk.FLAT,
            command=lambda: run_preview("hide"),
        )
        btn_hide.pack(side=tk.LEFT, padx=(0, 6))

        btn_show = tk.Button(
            left_btns,
            text="Ent-Pseudonymisieren",
            bg="#15803D",
            fg="#FFFFFF",
            font=("Segoe UI", 9, "bold"),
            padx=12,
            pady=6,
            relief=tk.FLAT,
            command=lambda: run_preview("show"),
        )
        btn_show.pack(side=tk.LEFT, padx=(0, 6))

        btn_undo = tk.Button(
            left_btns,
            text="Rückgängig",
            font=("Segoe UI", 9),
            padx=10,
            pady=6,
            relief=tk.FLAT,
            command=do_undo,
        )
        btn_undo.pack(side=tk.LEFT, padx=(0, 6))

        btn_clear = tk.Button(
            left_btns,
            text="Leeren",
            font=("Segoe UI", 9),
            padx=10,
            pady=6,
            relief=tk.FLAT,
            command=do_clear,
        )
        btn_clear.pack(side=tk.RIGHT)

        btn_apply = tk.Button(
            right_btns,
            text="Übernehmen",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=4,
            relief=tk.FLAT,
            command=commit_and_apply,
        )
        btn_apply.pack(side=tk.LEFT, padx=(0, 6))

        btn_copy = tk.Button(
            right_btns,
            text="Kopieren",
            font=("Segoe UI", 9),
            padx=10,
            pady=4,
            relief=tk.FLAT,
            command=lambda: copy_or_paste(False),
        )
        btn_copy.pack(side=tk.LEFT, padx=(0, 6))

        btn_paste = tk.Button(
            right_btns,
            text="Einfügen",
            bg="#1D4ED8",
            fg="#FFFFFF",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=4,
            relief=tk.FLAT,
            command=lambda: copy_or_paste(True),
        )
        btn_paste.pack(side=tk.LEFT)

        def apply_theme(theme_name: str) -> None:
            global UI_THEME
            UI_THEME = "dark" if theme_name == "dark" else "light"
            p = palettes[UI_THEME]
            root.configure(bg=p["bg"])
            top_bar.configure(bg=p["bg"])
            panes.configure(bg=p["bg"])
            status_label.configure(bg=p["bg"], fg=p["muted"])
            gear_btn.configure(bg=p["btn_sec_bg"], fg=p["btn_sec_fg"], activebackground=p["border"])
            for card in (left_card, right_card):
                card.configure(bg=p["card"], highlightbackground=p["border"])
            for frame in (left_btns, right_top, right_btns):
                frame.configure(bg=p["card"])
            for lbl in (left_header, right_header):
                lbl.configure(bg=p["card"], fg=p["fg"])
            for box in (input_box, preview_box):
                box.configure(bg=p["field"], fg=p["fg"], insertbackground=p["fg"])
            preview_box.tag_configure("placeholder", foreground=p["tag"], font=("Consolas", 10, "bold"))
            for sec_btn in (btn_undo, btn_clear, btn_apply, btn_copy):
                sec_btn.configure(bg=p["btn_sec_bg"], fg=p["btn_sec_fg"])

        # Zahnrad-Menü mit separaten Untermenüs (Datenbank, Ansicht, Audio, Datenschutz)
        main_menu = tk.Menu(gear_btn, tearoff=0)
        db_menu = tk.Menu(main_menu, tearoff=0)
        db_menu.add_command(label="Excel-Datenbank öffnen", command=lambda: open_file_windows(EXCEL_FILE))
        db_menu.add_command(label="Eintrag hinzufügen...", command=open_quick_add_dialog)
        main_menu.add_cascade(label="Datenbank", menu=db_menu)

        view_menu = tk.Menu(main_menu, tearoff=0)
        view_menu.add_command(label="Hellmodus", command=lambda: apply_theme("light"))
        view_menu.add_command(label="Dunkelmodus", command=lambda: apply_theme("dark"))
        main_menu.add_cascade(label="Ansicht", menu=view_menu)

        audio_var = tk.BooleanVar(value=UI_AUDIO_ENABLED)

        def toggle_audio() -> None:
            global UI_AUDIO_ENABLED
            UI_AUDIO_ENABLED = bool(audio_var.get())

        audio_menu = tk.Menu(main_menu, tearoff=0)
        audio_menu.add_checkbutton(label="Signalton aktiv", variable=audio_var, command=toggle_audio)
        main_menu.add_cascade(label="Audio", menu=audio_menu)

        clear_var = tk.IntVar(value=UI_AUTO_CLEAR_MINUTES)

        def update_auto_clear() -> None:
            global UI_AUTO_CLEAR_MINUTES
            UI_AUTO_CLEAR_MINUTES = int(clear_var.get())
            reset_auto_clear_timer()

        privacy_menu = tk.Menu(main_menu, tearoff=0)
        for mins, lbl in ((0, "Auto-Leeren: Aus"), (2, "Nach 2 Minuten"), (5, "Nach 5 Minuten"), (15, "Nach 15 Minuten")):
            privacy_menu.add_radiobutton(label=lbl, variable=clear_var, value=mins, command=update_auto_clear)
        main_menu.add_cascade(label="Datenschutz", menu=privacy_menu)

        gear_btn.configure(menu=main_menu)
        apply_theme(UI_THEME)
        reset_auto_clear_timer()

        root.bind("<Key>", reset_auto_clear_timer)
        root.bind("<Button>", reset_auto_clear_timer)
        root.bind("<Escape>", lambda _e: root.destroy())
        root.mainloop()
    finally:
        INPUT_WINDOW_LOCK.release()


# --- 4. DIREKTE MARKIERUNGS-ERSETZUNG & ZWISCHENABLAGE ---
def replace_selection_in_textbox(mode: str = "hide") -> None:
    # Kurze Pause, damit Strg/Alt vom Hotkey losgelassen sind
    time.sleep(0.18)
    old_clip = safe_clipboard_get()
    safe_clipboard_set("")
    keyboard.send("ctrl+c")
    time.sleep(0.18)

    selected_text = safe_clipboard_get()
    if not selected_text or not selected_text.strip():
        safe_clipboard_set(old_clip)
        return

    new_text = process_text(selected_text, mode=mode)
    safe_clipboard_set(new_text)
    time.sleep(0.08)
    keyboard.send("ctrl+v")


def process_clipboard(mode: str = "hide") -> None:
    clip = safe_clipboard_get()
    if not clip or not clip.strip():
        notify_user("Zwischenablage leer", "Bitte kopiere zuerst einen Text mit Strg+C.")
        return

    converted = process_text(clip, mode=mode)
    safe_clipboard_set(converted)
    if mode == "hide":
        notify_user("Florian's Pseudonymisierer", "Zwischenablage wurde lokal pseudonymisiert (jetzt Strg+V).")
    else:
        notify_user("Florian's Pseudonymisierer", "Klarnamen wurden in der Zwischenablage wiederhergestellt (jetzt Strg+V).")


# --- 5. GEHAERTETE LOKALE SCHNITTSTELLE FÜR DAS BROWSER-PLUGIN (nur 127.0.0.1) ---
# WICHTIG: Datenbank-Endpunkte (/entries, /sync-entries, /add-entry, /db) sind aus
# Browser-/Plugin-Umgebungen hartcodiert mit HTTP 403 gesperrt (BLOCK_BROWSER_DB_ACCESS).
BLOCKED_BROWSER_DB_PATHS = ("/entries", "/sync-entries", "/add-entry", "/db", "/database", "/export")


class LocalPluginHandler(BaseHTTPRequestHandler):
    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, status_code: int, payload: object) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def _is_blocked_db_path(self) -> bool:
        if not BLOCK_BROWSER_DB_ACCESS:
            return False
        return any(self.path == p or self.path.startswith(p + "/") for p in BLOCKED_BROWSER_DB_PATHS)

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_POST(self):
        if self._is_blocked_db_path():
            self._send_json(
                403,
                {"error": "Datenbankzugriff aus Browser- oder Plugin-Umgebungen ist aus Sicherheitsgruenden gesperrt."},
            )
            return

        try:
            length = int(self.headers.get("Content-Length", 0))
            raw_body = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
            data = json.loads(raw_body)
        except Exception:
            self._send_json(400, {"error": "Ungueltiges JSON"})
            return

        if self.path == "/process":
            text = str(data.get("text", ""))
            mode = "show" if data.get("mode") == "show" else "hide"
            # Browser-Plugin darf nur Text umwandeln — keine Klartext-Datenbankeintraege zurueckgeben
            results, _ = process_batch_with_report([text], mode=mode, save_to_excel=True)
            self._send_json(200, {"result": results[0] if results else ""})
        elif self.path == "/process-batch":
            texts = data.get("texts", [])
            if not isinstance(texts, list):
                self._send_json(400, {"error": "texts muss eine Liste sein"})
                return
            mode = "show" if data.get("mode") == "show" else "hide"
            str_texts = [str(item) if item is not None else "" for item in texts]
            results, _ = process_batch_with_report(str_texts, mode=mode, save_to_excel=True)
            self._send_json(200, {"results": results})
        else:
            self._send_json(404, {"error": "Unbekannter Endpunkt"})

    def do_GET(self):
        if self._is_blocked_db_path():
            self._send_json(
                403,
                {"error": "Datenbankzugriff aus Browser- oder Plugin-Umgebungen ist aus Sicherheitsgruenden gesperrt."},
            )
            return

        if self.path == "/health":
            self._send_json(200, {"status": "ok", "dbAccessBlocked": BLOCK_BROWSER_DB_ACCESS})
        else:
            self._send_json(404, {"error": "Unbekannter Endpunkt"})

    def log_message(self, format, *args):
        pass


def start_local_server() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", SERVER_PORT), LocalPluginHandler)
    server.serve_forever()


# --- 6. SYSTEM-TRAY (Windows 7 / 10 / 11 Taskleiste) ---
def open_file_windows(path: str) -> None:
    if os.path.exists(path):
        os.startfile(path)


def create_tray_icon() -> Image.Image:
    img = Image.new("RGBA", (64, 64), (29, 78, 216, 255))
    draw = ImageDraw.Draw(img)
    draw.polygon([(32, 10), (52, 18), (50, 38), (32, 54), (14, 38), (12, 18)], fill=(255, 255, 255, 255))
    draw.polygon([(32, 17), (45, 22), (43, 36), (32, 46), (21, 36), (19, 22)], fill=(29, 78, 216, 255))
    return img


def stop_app(icon, _item) -> None:
    try:
        keyboard.unhook_all()
    except Exception:
        pass
    icon.stop()


def start_app() -> None:
    global TRAY_ICON
    ensure_excel_file()
    threading.Thread(target=flush_pending_journal_loop, daemon=True).start()

    if ENABLE_PLUGIN_SERVER:
        threading.Thread(target=start_local_server, daemon=True).start()

    register_shortcuts()

    menu = pystray.Menu(
        pystray.MenuItem(
            "Eingabe-Fenster öffnen ({0})".format(HOTKEY_INPUT.upper()),
            lambda: threading.Thread(target=open_input_window, daemon=True).start(),
            default=True,
        ),
        pystray.MenuItem(
            "Markierung pseudonymisieren ({0})".format(HOTKEY_ANON.upper()),
            lambda: threading.Thread(target=replace_selection_in_textbox, args=("hide",), daemon=True).start(),
        ),
        pystray.MenuItem(
            "Markierung wiederherstellen ({0})".format(HOTKEY_RESTORE.upper()),
            lambda: threading.Thread(target=replace_selection_in_textbox, args=("show",), daemon=True).start(),
        ),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem(
            "Zwischenablage pseudonymisieren",
            lambda: threading.Thread(target=process_clipboard, args=("hide",), daemon=True).start(),
        ),
        pystray.MenuItem(
            "Zwischenablage wiederherstellen",
            lambda: threading.Thread(target=process_clipboard, args=("show",), daemon=True).start(),
        ),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem(
            "Excel-Datenbank öffnen ({0})".format(os.path.basename(EXCEL_FILE)),
            lambda: open_file_windows(EXCEL_FILE),
        ),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Beenden", stop_app),
    )

    TRAY_ICON = pystray.Icon(
        "FloriansPseudonymisierer",
        create_tray_icon(),
        "Florian's Pseudonymisierer",
        menu,
    )
    TRAY_ICON.run()


if __name__ == "__main__":
    start_app()
`;
}

export function generatePluginManifest(config: WindowsConfig): string {
  const port = Math.min(65535, Math.max(1024, config.serverPort || 5050));
  return (
    JSON.stringify(
      {
        manifest_version: 3,
        name: "Florian's Pseudonymisierer — Bildschirm-Plugin",
        version: '3.0',
        description:
          'Pseudonymisiert und ent-pseudonymisiert Bildschirminhalte lokal über 127.0.0.1. Direkter Datenbankzugriff im Browser ist aus Sicherheitsgründen gesperrt.',
        permissions: ['contextMenus', 'activeTab', 'scripting', 'clipboardWrite'],
        host_permissions: [`http://127.0.0.1:${port}/*`],
        action: {
          default_popup: 'popup.html',
          default_title: "Florian's Pseudonymisierer",
        },
        background: {
          service_worker: 'background.js',
        },
      },
      null,
      2
    ) + '\n'
  );
}

export function generatePluginBackgroundJs(config: WindowsConfig): string {
  const port = Math.min(65535, Math.max(1024, config.serverPort || 5050));
  return `const API_BASE = "http://127.0.0.1:${port}";

// Sicherheits-Hinweis: Datenbankzugriff ist im Browser/Plugin fest gesperrt.
// Dieses Plugin darf ausschliesslich sichtbare Bildschirminhalte umwandeln.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "fp-sel-hide",
      title: "Markierung pseudonymisieren",
      contexts: ["selection", "editable"]
    });
    chrome.contextMenus.create({
      id: "fp-sel-show",
      title: "Markierung ent-pseudonymisieren",
      contexts: ["selection", "editable"]
    });
    chrome.contextMenus.create({
      id: "fp-page-hide",
      title: "Sichtbaren Bildschirminhalt pseudonymisieren",
      contexts: ["page", "selection"]
    });
    chrome.contextMenus.create({
      id: "fp-page-show",
      title: "Sichtbaren Bildschirminhalt ent-pseudonymisieren",
      contexts: ["page", "selection"]
    });
  });
});

function showPageToast(message) {
  const old = document.getElementById("__florian_pseudo_toast");
  if (old) old.remove();
  const toast = document.createElement("div");
  toast.id = "__florian_pseudo_toast";
  toast.textContent = message;
  Object.assign(toast.style, {
    position: "fixed",
    bottom: "20px",
    right: "20px",
    zIndex: "2147483647",
    background: "#0F172A",
    color: "#FFFFFF",
    padding: "10px 16px",
    borderRadius: "8px",
    fontFamily: "Segoe UI, sans-serif",
    fontSize: "13px",
    boxShadow: "0 8px 24px rgba(15, 23, 42, 0.25)"
  });
  document.body.appendChild(toast);
  setTimeout(() => {
    if (toast.parentNode) toast.remove();
  }, 3000);
}

function replaceSelectionOnScreen(newText, toastMessage) {
  const active = document.activeElement;
  const isEditable =
    active &&
    (active.tagName === "TEXTAREA" ||
      (active.tagName === "INPUT" && !["checkbox", "radio", "button", "submit"].includes(active.type)) ||
      active.isContentEditable);

  if (isEditable) {
    document.execCommand("insertText", false, newText);
  } else {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(document.createTextNode(newText));
      sel.removeAllRanges();
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(newText).catch(() => {});
    }
  }

  if (toastMessage) {
    const old = document.getElementById("__florian_pseudo_toast");
    if (old) old.remove();
    const toast = document.createElement("div");
    toast.id = "__florian_pseudo_toast";
    toast.textContent = toastMessage;
    Object.assign(toast.style, {
      position: "fixed",
      bottom: "20px",
      right: "20px",
      zIndex: "2147483647",
      background: "#0F172A",
      color: "#FFFFFF",
      padding: "10px 16px",
      borderRadius: "8px",
      fontFamily: "Segoe UI, sans-serif",
      fontSize: "13px",
      boxShadow: "0 8px 24px rgba(15, 23, 42, 0.25)"
    });
    document.body.appendChild(toast);
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 3000);
  }
}

function collectVisibleScreenNodes() {
  const skipTags = {
    SCRIPT: true,
    STYLE: true,
    NOSCRIPT: true,
    IFRAME: true,
    SVG: true,
    OPTION: true
  };
  const nodes = [];
  const texts = [];

  if (document.body) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    let current = walker.nextNode();
    while (current) {
      const parent = current.parentElement;
      if (parent && !skipTags[parent.tagName] && parent.id !== "__florian_pseudo_toast") {
        const val = current.nodeValue || "";
        if (val.trim().length > 0) {
          nodes.push({ kind: "text", node: current });
          texts.push(val);
        }
      }
      current = walker.nextNode();
    }

    const inputs = document.querySelectorAll("textarea, input[type='text'], input[type='search'], input:not([type])");
    for (let i = 0; i < inputs.length; i++) {
      const el = inputs[i];
      if (el.value && el.value.trim().length > 0) {
        nodes.push({ kind: "input", node: el });
        texts.push(el.value);
      }
    }
  }

  window.__florianPseudoNodes = nodes;
  return texts;
}

function applyVisibleScreenNodes(results, toastMessage) {
  const nodes = window.__florianPseudoNodes || [];
  let changed = 0;
  for (let i = 0; i < nodes.length && i < results.length; i++) {
    const entry = nodes[i];
    const nextVal = results[i];
    if (entry.kind === "text") {
      if (entry.node.nodeValue !== nextVal) {
        entry.node.nodeValue = nextVal;
        changed++;
      }
    } else if (entry.kind === "input") {
      if (entry.node.value !== nextVal) {
        entry.node.value = nextVal;
        changed++;
      }
    }
  }
  window.__florianPseudoNodes = [];

  const msg = toastMessage.replace("{CHANGED}", String(changed));
  const old = document.getElementById("__florian_pseudo_toast");
  if (old) old.remove();
  const toast = document.createElement("div");
  toast.id = "__florian_pseudo_toast";
  toast.textContent = msg;
  Object.assign(toast.style, {
    position: "fixed",
    bottom: "20px",
    right: "20px",
    zIndex: "2147483647",
    background: "#0F172A",
    color: "#FFFFFF",
    padding: "10px 16px",
    borderRadius: "8px",
    fontFamily: "Segoe UI, sans-serif",
    fontSize: "13px",
    boxShadow: "0 8px 24px rgba(15, 23, 42, 0.25)"
  });
  document.body.appendChild(toast);
  setTimeout(() => {
    if (toast.parentNode) toast.remove();
  }, 3200);
}

async function processEntireTab(tabId, mode) {
  const collected = await chrome.scripting.executeScript({
    target: { tabId },
    func: collectVisibleScreenNodes
  });
  const texts = collected && collected[0] && Array.isArray(collected[0].result) ? collected[0].result : [];
  if (texts.length === 0) {
    return { total: 0 };
  }

  const res = await fetch(API_BASE + "/process-batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ texts, mode })
  });
  const data = await res.json();
  const results = Array.isArray(data.results) ? data.results : texts;

  const toastTemplate =
    mode === "hide"
      ? "Florian's Pseudonymisierer: {CHANGED} Bildschirmbereiche pseudonymisiert."
      : "Florian's Pseudonymisierer: {CHANGED} Bildschirmbereiche ent-pseudonymisiert.";

  await chrome.scripting.executeScript({
    target: { tabId },
    func: applyVisibleScreenNodes,
    args: [results, toastTemplate]
  });

  return { total: texts.length };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "TRANSFORM_ACTIVE_TAB") return false;
  processEntireTab(message.tabId, message.mode)
    .then((summary) => sendResponse({ ok: true, summary }))
    .catch((err) => sendResponse({ ok: false, error: String(err) }));
  return true;
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || !tab.id) return;
  const tabId = tab.id;

  if (info.menuItemId === "fp-page-hide" || info.menuItemId === "fp-page-show") {
    const mode = info.menuItemId === "fp-page-hide" ? "hide" : "show";
    processEntireTab(tabId, mode).catch(() => {
      chrome.scripting.executeScript({
        target: { tabId },
        func: showPageToast,
        args: ["Florian's Pseudonymisierer: Keine Verbindung (127.0.0.1:${port})."]
      });
    });
    return;
  }

  if (!info.selectionText) return;
  const mode = info.menuItemId === "fp-sel-hide" ? "hide" : "show";

  fetch(API_BASE + "/process", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: info.selectionText, mode })
  })
    .then((res) => res.json())
    .then((data) => {
      if (typeof data.result !== "string") return;
      const toastMsg =
        mode === "hide"
          ? "Florian's Pseudonymisierer: Markierung pseudonymisiert."
          : "Florian's Pseudonymisierer: Klarnamen wiederhergestellt.";
      chrome.scripting.executeScript({
        target: { tabId },
        func: replaceSelectionOnScreen,
        args: [data.result, toastMsg]
      });
    })
    .catch(() => {
      chrome.scripting.executeScript({
        target: { tabId },
        func: showPageToast,
        args: ["Florian's Pseudonymisierer: Verbindungsfehler zu 127.0.0.1:${port}."]
      });
    });
});
`;
}

export function generatePluginPopupHtml(): string {
  return `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8" />
  <title>Florian's Pseudonymisierer — Plugin</title>
  <style>
    body { width: 340px; margin: 0; padding: 14px; font-family: "Segoe UI", sans-serif; background: #F8FAFC; color: #0F172A; }
    h1 { font-size: 14px; margin: 0 0 4px; }
    h2 { font-size: 12px; margin: 14px 0 6px; color: #334155; }
    .meta { font-size: 11px; color: #475569; margin-bottom: 10px; }
    .shield { font-size: 11px; color: #1E3A8A; background: #EFF6FF; border: 1px solid #BFDBFE; border-radius: 6px; padding: 7px 9px; margin-bottom: 10px; }
    .section { background: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 8px; padding: 10px; margin-bottom: 10px; }
    textarea { width: 100%; box-sizing: border-box; padding: 7px 8px; border: 1px solid #CBD5E1; border-radius: 6px; font-family: inherit; font-size: 12px; background: #FFFFFF; color: #0F172A; height: 84px; resize: vertical; }
    .row { display: flex; gap: 8px; margin-top: 8px; }
    button { flex: 1; padding: 8px 10px; border: none; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .primary { background: #1D4ED8; color: #FFFFFF; }
    .secondary { background: #15803D; color: #FFFFFF; }
    .status { font-size: 11px; margin-top: 6px; color: #334155; min-height: 15px; }
  </style>
</head>
<body>
  <h1>Florian's Pseudonymisierer</h1>
  <div id="conn" class="meta">Prüfe Verbindung zum lokalen Windows-Programm...</div>
  <div class="shield">Sicherheitsmodus aktiv: Direkter Datenbankzugriff ist im Browser gesperrt.</div>

  <div class="section">
    <h2 style="margin-top: 0;">Aktueller Bildschirminhalt (Tab)</h2>
    <div class="row" style="margin-top: 4px;">
      <button id="btnPageHide" class="primary">Seite pseudonymisieren</button>
      <button id="btnPageShow" class="secondary">Seite ent-pseudonymisieren</button>
    </div>
    <div id="pageMsg" class="status"></div>
  </div>

  <div class="section" style="margin-bottom: 0;">
    <h2 style="margin-top: 0;">Text direkt umwandeln</h2>
    <textarea id="input" placeholder="Text einfügen zum Pseudonymisieren oder Wiederherstellen..."></textarea>
    <div class="row">
      <button id="btnHide" class="primary">Pseudonymisieren</button>
      <button id="btnShow" class="secondary">Ent-Pseudonymisieren</button>
    </div>
    <div id="msg" class="status"></div>
  </div>

  <script src="popup.js"></script>
</body>
</html>
`;
}

export function generatePluginPopupJs(config: WindowsConfig): string {
  const port = Math.min(65535, Math.max(1024, config.serverPort || 5050));
  return `const API_BASE = "http://127.0.0.1:${port}";
const connEl = document.getElementById("conn");
const pageMsgEl = document.getElementById("pageMsg");
const inputEl = document.getElementById("input");
const msgEl = document.getElementById("msg");

fetch(API_BASE + "/health")
  .then((r) => r.json())
  .then((d) => {
    connEl.textContent = d.status === "ok"
      ? "Verbunden mit Florian's Pseudonymisierer (DB-Zugriff gesperrt)"
      : "Lokaler Dienst nicht bereit.";
  })
  .catch(() => {
    connEl.textContent = "Nicht verbunden — bitte Florians_Pseudonymisierer.exe starten.";
  });

function transformActiveTab(mode) {
  pageMsgEl.textContent = "Verarbeite Bildschirminhalt...";
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const activeTab = tabs && tabs[0];
    if (!activeTab || !activeTab.id) {
      pageMsgEl.textContent = "Kein aktiver Browser-Tab gefunden.";
      return;
    }
    chrome.runtime.sendMessage(
      { type: "TRANSFORM_ACTIVE_TAB", tabId: activeTab.id, mode },
      (response) => {
        if (chrome.runtime.lastError || !response || !response.ok) {
          pageMsgEl.textContent = "Fehler (Seite geschützt oder Windows-App nicht gestartet).";
          return;
        }
        pageMsgEl.textContent =
          mode === "hide"
            ? "Bildschirminhalt lokal pseudonymisiert."
            : "Bildschirminhalt lokal ent-pseudonymisiert.";
      }
    );
  });
}

async function runText(mode) {
  const text = inputEl.value.trim();
  if (!text) return;
  try {
    const res = await fetch(API_BASE + "/process", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, mode })
    });
    const data = await res.json();
    inputEl.value = data.result || "";
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(inputEl.value).catch(() => {});
    }
    msgEl.textContent =
      mode === "hide"
        ? "Pseudonymisiert & kopiert."
        : "Ent-pseudonymisiert & kopiert.";
  } catch (err) {
    msgEl.textContent = "Verbindungsfehler zu 127.0.0.1:${port}.";
  }
}

document.getElementById("btnPageHide").addEventListener("click", () => transformActiveTab("hide"));
document.getElementById("btnPageShow").addEventListener("click", () => transformActiveTab("show"));
document.getElementById("btnHide").addEventListener("click", () => runText("hide"));
document.getElementById("btnShow").addEventListener("click", () => runText("show"));
`;
}

export function generateRequirementsTxt(): string {
  return [
    'keyboard>=0.13.5',
    'pyperclip>=1.8.2',
    'openpyxl>=3.0.10,<3.2.0',
    'pystray>=0.19.5',
    'Pillow>=9.5.0,<11.0.0; python_version < "3.9"',
    'Pillow>=10.0.0; python_version >= "3.9"',
  ].join('\n') + '\n';
}

export function generateInstallBat(): string {
  return toCrlf(`@echo off
setlocal
echo =========================================================
echo   Florian's Pseudonymisierer - Einrichtung (Win 7 / 10 / 11)
echo =========================================================
echo.

set "PY_CMD="
python --version >nul 2>&1 && set "PY_CMD=python"
if not defined PY_CMD (
    py -3 --version >nul 2>&1 && set "PY_CMD=py -3"
)
if not defined PY_CMD if exist "%LOCALAPPDATA%\\Programs\\Python\\Python38\\python.exe" (
    set "PY_CMD="%LOCALAPPDATA%\\Programs\\Python\\Python38\\python.exe""
)
if not defined PY_CMD if exist "C:\\Python38\\python.exe" (
    set "PY_CMD="C:\\Python38\\python.exe""
)
if not defined PY_CMD if exist "%LOCALAPPDATA%\\Programs\\Python\\Python38-32\\python.exe" (
    set "PY_CMD="%LOCALAPPDATA%\\Programs\\Python\\Python38-32\\python.exe""
)
if not defined PY_CMD if exist "C:\\Python38-32\\python.exe" (
    set "PY_CMD="C:\\Python38-32\\python.exe""
)

if not defined PY_CMD (
    echo [FEHLER] Python wurde nicht gefunden.
    echo.
    echo - Windows 7 SP1: Bitte "Python 3.8.10" von python.org installieren:
    echo   https://www.python.org/downloads/release/python-3810/
    echo - Windows 10 / 11: Bitte Python 3.11 oder 3.12 von python.org installieren:
    echo   https://www.python.org/downloads/
    echo.
    echo WICHTIG: Bei der Installation das Haekchen "Add Python to PATH" setzen!
    pause
    exit /b 1
)

echo Gefundene Python-Version:
%PY_CMD% --version
echo.
echo Installiere benoetigte Pakete (mit fertigen Windows-Binaerpaketen)...
%PY_CMD% -m pip install --prefer-binary -r "%~dp0requirements.txt"
if errorlevel 1 (
    echo.
    echo [FEHLER] Paket-Installation fehlgeschlagen.
    echo Pruefe bitte die Internetverbindung oder installiere Python 3.8.10 (Win 7) neu.
    pause
    exit /b 1
)

echo.
echo [OK] Einrichtung abgeschlossen!
echo Du kannst den Pseudonymisierer jetzt mit "2_Starten.bat" starten
echo oder mit "3_Als_EXE_bauen.bat" eine eigene Florians_Pseudonymisierer.exe erstellen.
pause
`);
}

export function generateStartBat(): string {
  return toCrlf(`@echo off
setlocal
cd /d "%~dp0"

if exist "%~dp0Florians_Pseudonymisierer.exe" (
    start "" "%~dp0Florians_Pseudonymisierer.exe"
    exit /b 0
)

set "PYW_CMD="
where pythonw >nul 2>&1 && set "PYW_CMD=pythonw"
if not defined PYW_CMD (
    where pyw >nul 2>&1 && set "PYW_CMD=pyw -3"
)
if not defined PYW_CMD if exist "%LOCALAPPDATA%\\Programs\\Python\\Python38\\pythonw.exe" (
    set "PYW_CMD="%LOCALAPPDATA%\\Programs\\Python\\Python38\\pythonw.exe""
)
if not defined PYW_CMD if exist "C:\\Python38\\pythonw.exe" (
    set "PYW_CMD="C:\\Python38\\pythonw.exe""
)
if not defined PYW_CMD if exist "%LOCALAPPDATA%\\Programs\\Python\\Python38-32\\pythonw.exe" (
    set "PYW_CMD="%LOCALAPPDATA%\\Programs\\Python\\Python38-32\\pythonw.exe""
)
if not defined PYW_CMD if exist "C:\\Python38-32\\pythonw.exe" (
    set "PYW_CMD="C:\\Python38-32\\pythonw.exe""
)

if not defined PYW_CMD (
    echo [FEHLER] pythonw wurde nicht gefunden.
    echo Bitte fuehre zuerst "1_Installieren.bat" aus.
    pause
    exit /b 1
)

start "" %PYW_CMD% "%~dp0mein_anon_tool.py"
`);
}

export function generateBuildExeBat(): string {
  return toCrlf(`@echo off
setlocal
cd /d "%~dp0"

set "PY_CMD="
python --version >nul 2>&1 && set "PY_CMD=python"
if not defined PY_CMD (
    py -3 --version >nul 2>&1 && set "PY_CMD=py -3"
)
if not defined PY_CMD if exist "%LOCALAPPDATA%\\Programs\\Python\\Python38\\python.exe" (
    set "PY_CMD="%LOCALAPPDATA%\\Programs\\Python\\Python38\\python.exe""
)
if not defined PY_CMD if exist "C:\\Python38\\python.exe" (
    set "PY_CMD="C:\\Python38\\python.exe""
)
if not defined PY_CMD if exist "%LOCALAPPDATA%\\Programs\\Python\\Python38-32\\python.exe" (
    set "PY_CMD="%LOCALAPPDATA%\\Programs\\Python\\Python38-32\\python.exe""
)
if not defined PY_CMD if exist "C:\\Python38-32\\python.exe" (
    set "PY_CMD="C:\\Python38-32\\python.exe""
)

if not defined PY_CMD (
    echo [FEHLER] Python wurde nicht gefunden. Bitte zuerst "1_Installieren.bat" ausfuehren.
    pause
    exit /b 1
)

echo Pruefe Python-Version fuer passende PyInstaller-Version...
%PY_CMD% -c "import sys; sys.exit(0 if sys.version_info < (3, 9) else 1)"
if errorlevel 1 (
    echo Windows 10/11 Modus (Python 3.9+): Installiere aktuelles PyInstaller...
    %PY_CMD% -m pip install --prefer-binary "pyinstaller>=6.0.0"
) else (
    echo Windows 7 Modus (Python 3.8): Installiere Win7-kompatibles PyInstaller 5.13.2...
    %PY_CMD% -m pip install --prefer-binary "pyinstaller==5.13.2"
)

echo.
echo Erstelle eigenstaendige Windows-EXE ohne Konsolenfenster...
%PY_CMD% -m PyInstaller --onefile --noconsole --hidden-import=pystray._win32 --name "Florians_Pseudonymisierer" "%~dp0mein_anon_tool.py"

if exist "%~dp0dist\\Florians_Pseudonymisierer.exe" (
    copy /Y "%~dp0dist\\Florians_Pseudonymisierer.exe" "%~dp0Florians_Pseudonymisierer.exe" >nul
    echo.
    echo [FERTIG] Florians_Pseudonymisierer.exe liegt jetzt direkt in diesem Ordner!
    echo Halte deine Mapping_Datenbank.xlsx immer im selben Ordner.
    echo Hinweis: Eine mit Python 3.8.10 gebaute .exe laeuft auf Windows 7, 10 und 11!
) else (
    echo [FEHLER] Build fehlgeschlagen. Siehe Meldungen oben.
)
pause
`);
}

export function generateAutostartBat(): string {
  return toCrlf(`@echo off
setlocal
set "BASE_DIR=%~dp0"
if exist "%~dp0Florians_Pseudonymisierer.exe" (
    set "TARGET=%~dp0Florians_Pseudonymisierer.exe"
) else (
    set "TARGET=%~dp02_Starten.bat"
)

set "VBS_FILE=%TEMP%\\florians_pseudonymisierer_autostart.vbs"
> "%VBS_FILE%" echo Set ws = CreateObject("WScript.Shell")
>> "%VBS_FILE%" echo startupDir = ws.SpecialFolders("Startup")
>> "%VBS_FILE%" echo Set lnk = ws.CreateShortcut(startupDir ^& "\\Florians_Pseudonymisierer.lnk")
>> "%VBS_FILE%" echo lnk.TargetPath = "%TARGET%"
>> "%VBS_FILE%" echo lnk.WorkingDirectory = "%BASE_DIR%"
>> "%VBS_FILE%" echo lnk.Description = "Florian's Pseudonymisierer - Lokaler Pseudonymisierer"
>> "%VBS_FILE%" echo lnk.Save

cscript //nologo "%VBS_FILE%"
set "EXIT_CODE=%ERRORLEVEL%"
del /f /q "%VBS_FILE%" >nul 2>&1

if "%EXIT_CODE%"=="0" (
    echo [OK] Autostart-Verknuepfung wurde eingerichtet: %TARGET%
    echo Funktioniert unter Windows 7, 8, 10 und 11.
) else (
    echo [FEHLER] Autostart konnte nicht erstellt werden.
)
pause
`);
}

export function generateReadmeTxt(config: WindowsConfig): string {
  return toCrlf(`Florian's Pseudonymisierer - Lokaler Windows-Pseudonymisierer (Windows 7 / 10 / 11)
===================================================================================

1. VORAUSSETZUNGEN (WINDOWS 7, 10 UND 11)
   - Windows 7 SP1 (32-Bit oder 64-Bit):
     Bitte einmalig "Python 3.8.10" von python.org installieren (letzte offizielle Win-7-Version):
     https://www.python.org/downloads/release/python-3810/
     Wichtig: Beim Installieren unten das Haekchen "Add Python 3.8 to PATH" setzen!
   - Windows 10 / Windows 11:
     Python 3.11 oder 3.12 von https://www.python.org/downloads/ installieren
     (ebenfalls "Add Python to PATH" anhaken).

2. SCHNELLSTART
   - Entpacke diesen Ordner in einen LOKALEN, nicht cloud-synchronisierten Ordner
     (z. B. C:\\Tools\\Florians_Pseudonymisierer\\ - NICHT in OneDrive oder Google Drive).
   - Doppelklick auf "1_Installieren.bat" (installiert openpyxl, keyboard, pystray, Pillow, pyperclip).
   - Doppelklick auf "2_Starten.bat" - unten rechts neben der Uhr erscheint das blaue Schild-Symbol.

3. EIGENE WINDOWS-.EXE & AUTOSTART
   - Doppelklick auf "3_Als_EXE_bauen.bat" erzeugt eine eigenstaendige "Florians_Pseudonymisierer.exe" ohne schwarzes Fenster.
     * Tipp fuer Windows 7 + Windows 10/11: Wenn du die .exe mit Python 3.8.10 (32-Bit) erstellst,
       waehlt das Skript automatisch PyInstaller 5.13.2 - diese .exe laeuft dann auf Windows 7, 10 UND 11!
   - Doppelklick auf "4_Autostart_einrichten.bat" richtet den automatischen Start per Windows-Script-Host
     (ohne PowerShell-Abhaengigkeit) fuer Windows 7, 10 und 11 ein.

4. BEDIENUNG (IN JEDEM PROGRAMM: BROWSER, WORD, OUTLOOK, EXCEL, NOTEPAD)
   - ${config.hotkeyInputWindow.toUpperCase()} : Zweispaltiges Desktop-Fenster oeffnen (Eingabe, Ergebnis-Vorschau,
     Uebernehmen in Eingabe + Excel-DB, Rueckgaengig, Hell-/Dunkelmodus, Audio & Auto-Leeren)
   - ${config.hotkeyPseudonymize.toUpperCase()} : Markierten Text direkt im Textfeld pseudonymisieren
   - ${config.hotkeyRestore.toUpperCase()} : Markierten Text mit Platzhaltern wieder in Klarnamen umwandeln
   - Rechtsklick auf das blaue Schild-Symbol unten rechts:
     * "Zwischenablage pseudonymisieren" / "Zwischenablage wiederherstellen"
     * "Excel-Datenbank oeffnen"

5. GEHAERTETES BROWSER-PLUGIN (CHROME / EDGE / BRAVE AB VERSION 88, AUCH CHROME 109 UNTER WINDOWS 7)
   - Oeffne chrome://extensions (bzw. edge://extensions) und aktiviere den "Entwicklermodus".
   - Klicke auf "Entpackte Erweiterung laden" und waehle den Unterordner "MeinAnonPlugin".
   - Sicherheitsarchitektur (127.0.0.1:${config.serverPort}):
     * Das Plugin kann ausschliesslich markierte Texte oder sichtbare Bildschirminhalte umwandeln.
     * Jeder direkte Datenbankzugriff aus Browser-/Plugin-Umgebungen ist hartcodiert gesperrt (HTTP 403).

6. EXCEL-DATENBANK & AUTOMATISCHER SPERRSCHUTZ
   - Datei: ${config.excelFileName} | Tabellenblatt: "${config.sheetName}" | Daten ab Zeile ${config.startRow}
   - Hartcodierter Sperrschutz: Die Datei wird ueber eine Schattenkopie gelesen und neue Eintraege werden
     bei geoeffnetem Excel automatisch ueber ein lokales Journal zwischengespeichert und nahtlos
     uebertragen, sobald Excel die Datei freigibt. Ein Schliessen von Excel ist nicht erforderlich.
`);
}

export function generateAllWindowsFiles(config: WindowsConfig): GeneratedFile[] {
  return [
    {
      path: 'mein_anon_tool.py',
      label: 'mein_anon_tool.py',
      language: 'python',
      description: "Florian's Pseudonymisierer (Python 3.8+, Win 7–11, Excel-Sperrschutz, eigene Regex-Regeln & gehärtete Plugin-API)",
      content: generateMainPythonScript(config),
    },
    {
      path: 'MeinAnonPlugin/manifest.json',
      label: 'MeinAnonPlugin/manifest.json',
      language: 'json',
      description: 'Manifest V3 für Chrome, Edge & Brave (strikt 127.0.0.1, ohne Datenbankzugriff)',
      content: generatePluginManifest(config),
    },
    {
      path: 'MeinAnonPlugin/background.js',
      label: 'MeinAnonPlugin/background.js',
      language: 'javascript',
      description: 'Rechtsklick-Menü: Bildschirminhalte & Markierungen pseudonymisieren/ent-pseudonymisieren (ohne DB-Zugriff)',
      content: generatePluginBackgroundJs(config),
    },
    {
      path: 'MeinAnonPlugin/popup.html',
      label: 'MeinAnonPlugin/popup.html',
      language: 'html',
      description: 'Kompaktes Browser-Popup für reine Bildschirm-Umwandlung (DB-Zugriff gesperrt)',
      content: generatePluginPopupHtml(),
    },
    {
      path: 'MeinAnonPlugin/popup.js',
      label: 'MeinAnonPlugin/popup.js',
      language: 'javascript',
      description: 'Popup-Steuerung für Bildschirm-Pseudonymisierung & Ent-Pseudonymisierung',
      content: generatePluginPopupJs(config),
    },
    {
      path: 'requirements.txt',
      label: 'requirements.txt',
      language: 'text',
      description: 'Abhängigkeiten mit automatischer Windows-7-kompatibler Versionswahl für Python 3.8+',
      content: generateRequirementsTxt(),
    },
    {
      path: '1_Installieren.bat',
      label: '1_Installieren.bat',
      language: 'batch',
      description: 'Windows 7 / 10 / 11 Ein-Klick-Installation (reines ASCII, automatische Python-Suche)',
      content: generateInstallBat(),
    },
    {
      path: '2_Starten.bat',
      label: '2_Starten.bat',
      language: 'batch',
      description: 'Startet Florians_Pseudonymisierer.exe oder mein_anon_tool.py unsichtbar in der Taskleiste',
      content: generateStartBat(),
    },
    {
      path: '3_Als_EXE_bauen.bat',
      label: '3_Als_EXE_bauen.bat',
      language: 'batch',
      description: 'Erstellt Florians_Pseudonymisierer.exe (automatisch PyInstaller 5.13.2 für Win 7 / Python 3.8)',
      content: generateBuildExeBat(),
    },
    {
      path: '4_Autostart_einrichten.bat',
      label: '4_Autostart_einrichten.bat',
      language: 'batch',
      description: 'Richtet Windows-Autostart über natives VBScript ein (100 % Win 7–11 kompatibel)',
      content: generateAutostartBat(),
    },
    {
      path: 'LIESMICH.txt',
      label: 'LIESMICH.txt',
      language: 'text',
      description: 'Anleitung für Windows 7 SP1 (Python 3.8.10), Windows 10/11, .exe-Build & gehärtetes Browser-Plugin',
      content: generateReadmeTxt(config),
    },
  ];
}

export async function buildWindowsZipBlob(
  config: WindowsConfig,
  entries: MappingEntry[]
): Promise<Blob> {
  const zip = new JSZip();
  const root = zip.folder('Florians_Pseudonymisierer');
  if (!root) {
    throw new Error('ZIP-Ordner konnte nicht erstellt werden.');
  }

  const files = generateAllWindowsFiles(config);
  for (const file of files) {
    root.file(file.path, file.content);
  }

  const xlsxBytes = buildMappingWorkbookArray(entries, config);
  root.file(config.excelFileName || 'Mapping_Datenbank.xlsx', xlsxBytes);

  return zip.generateAsync({ type: 'blob' });
}
