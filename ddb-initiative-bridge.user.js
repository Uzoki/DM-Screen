// ==UserScript==
// @name         DM Screen - D&D Beyond Initiative Bridge
// @namespace    https://uzoki.github.io/DM-Screen/
// @version      1.1.0
// @description  Passes the initiative rolls of the open D&D Beyond Game Log to the DM Screen.
// @match        https://www.dndbeyond.com/campaigns/*
// @match        https://uzoki.github.io/DM-Screen/*
// @match        file:///*
// @noframes
// @run-at       document-idle
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// ==/UserScript==

// How it works:
//  - The same script runs on two pages: the D&D Beyond campaign page and the DM Screen.
//  - When the "Add Initiative from Campaign" button of the DM Screen is pressed, the DM Screen copy of
//    this script writes a request into the storage that both copies share.
//  - The D&D Beyond copy sees the request, reads every initiative roll in the Game Log that is open on
//    the campaign page, and writes them back into the shared storage.
//  - The DM Screen copy hands the rolls to the DM Screen page.
// Nothing is sent over the internet. The script only reads the Game Log text that is already on the screen.

(function () {
  'use strict';

  const CHANNEL = 'dm-screen-ddb-bridge';
  const REQUEST_KEY = 'ddbBridgeRequest';
  const RESPONSE_KEY = 'ddbBridgeResponse';
  const SETTLE_MS = 600;     // after the first answer, wait this long for answers from other campaign tabs
  const DEADLINE_MS = 4000;  // give up when no campaign tab has answered by then

  function parseJson(value) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string') return null;
    try {
      return JSON.parse(value);
    } catch (err) {
      return null;
    }
  }

  // ===================== D&D BEYOND CAMPAIGN PAGE =====================

  // D&D Beyond's class names look like "tss-cx78hg-Action": a code that can change, and a readable part
  // that stays. Only the readable part (the pieces between the dashes) is used to find things.
  function hasClassSegment(element, segment) {
    const names = element.classList;
    for (let i = 0; i < names.length; i++) {
      if (names[i].split('-').indexOf(segment) !== -1) return true;
    }
    return false;
  }

  function findByClassSegment(root, segment) {
    const candidates = root.querySelectorAll('[class]');
    for (let i = 0; i < candidates.length; i++) {
      if (hasClassSegment(candidates[i], segment)) return candidates[i];
    }
    return null;
  }

  function findGameLogList() {
    const lists = document.querySelectorAll('ol');
    for (let i = 0; i < lists.length; i++) {
      if (hasClassSegment(lists[i], 'GameLogEntries')) return lists[i];
    }
    return null;
  }

  // Reads every message of the open Game Log and returns the initiative rolls: { name, total, time }.
  function readGameLog() {
    const list = findGameLogList();
    if (!list) return { status: 'log-closed', entryCount: 0, rolls: [] };

    const rolls = [];
    let entryCount = 0;
    const entries = list.querySelectorAll(':scope > li');
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const timeEl = entry.querySelector('time[datetime]');
      if (!timeEl) continue; // the empty entry at the bottom of the list
      entryCount += 1;

      const actionEl = findByClassSegment(entry, 'Action');
      if (!actionEl || actionEl.textContent.trim().toLowerCase() !== 'initiative') continue;

      const senderEl = findByClassSegment(entry, 'Sender');
      const totalEl = findByClassSegment(entry, 'Total');
      const totalMatch = totalEl ? /-?\d+/.exec(totalEl.textContent) : null;
      const time = Date.parse(timeEl.getAttribute('datetime'));
      if (!senderEl || !totalMatch || isNaN(time)) continue;

      rolls.push({
        name: senderEl.textContent.trim(),
        total: parseInt(totalMatch[0], 10),
        time: time
      });
    }
    return { status: 'ok', entryCount: entryCount, rolls: rolls };
  }

  function startOnDndBeyond() {
    const tabId = Math.random().toString(36).slice(2);
    GM_addValueChangeListener(REQUEST_KEY, function (name, oldValue, newValue) {
      const request = parseJson(newValue);
      if (!request || typeof request.id !== 'string') return;

      let answer;
      try {
        answer = readGameLog();
      } catch (err) {
        answer = { status: 'read-error', entryCount: 0, rolls: [], message: String(err && err.message ? err.message : err) };
      }
      answer.id = request.id;
      answer.tabId = tabId;
      answer.answeredAt = Date.now();
      GM_setValue(RESPONSE_KEY, JSON.stringify(answer));
    });
  }

  // ========================= DM SCREEN PAGE ===========================

  function postToPage(payload) {
    const message = Object.assign({ channel: CHANNEL }, payload);
    window.postMessage(JSON.stringify(message), '*');
  }

  function handleRequest(id) {
    postToPage({ type: 'ack', id: id });

    const answers = [];
    let finished = false;
    let listenerId = null;
    let settleTimer = null;
    let deadlineTimer = null;

    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(settleTimer);
      clearTimeout(deadlineTimer);
      if (listenerId !== null) GM_removeValueChangeListener(listenerId);

      if (answers.length === 0) {
        postToPage({ type: 'result', id: id, status: 'no-answer', entryCount: 0, rolls: [], message: '' });
        return;
      }
      let best = answers[0];
      for (let i = 0; i < answers.length; i++) {
        if (answers[i].status === 'ok') {
          best = answers[i];
          break;
        }
      }
      postToPage({
        type: 'result',
        id: id,
        status: typeof best.status === 'string' ? best.status : 'read-error',
        entryCount: typeof best.entryCount === 'number' ? best.entryCount : 0,
        rolls: Array.isArray(best.rolls) ? best.rolls : [],
        message: typeof best.message === 'string' ? best.message : ''
      });
    }

    listenerId = GM_addValueChangeListener(RESPONSE_KEY, function (name, oldValue, newValue) {
      if (finished) return;
      const answer = parseJson(newValue);
      if (!answer || answer.id !== id) return;
      answers.push(answer);
      if (answers.length === 1) settleTimer = setTimeout(finish, SETTLE_MS);
    });
    deadlineTimer = setTimeout(finish, DEADLINE_MS);

    GM_setValue(REQUEST_KEY, JSON.stringify({ id: id, sentAt: Date.now() }));
  }

  function startOnDmScreen() {
    window.addEventListener('message', function (event) {
      const message = parseJson(event.data);
      if (!message || message.channel !== CHANNEL || message.type !== 'request' || typeof message.id !== 'string') return;
      handleRequest(message.id);
    });
  }

  // ============================== START ===============================

  // The DM Screen is either the website, or a local file (any local page that contains the
  // "Add Initiative from Campaign" button counts as the DM Screen; every other local file is ignored).
  const isDmScreen =
    window.location.hostname === 'uzoki.github.io' ||
    (window.location.protocol === 'file:' && !!document.getElementById('ddbImportBtn'));

  if (window.location.hostname === 'www.dndbeyond.com') {
    startOnDndBeyond();
  } else if (isDmScreen) {
    startOnDmScreen();
  }
})();
