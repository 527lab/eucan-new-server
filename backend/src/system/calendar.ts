import { Request,Response } from "express";
import { valid } from "../plugins/checkvalid";
import { mailer } from "../plugins/mailer";
import logger from "../plugins/logger";
import { sql } from "../plugins/sql";
import { main } from "../plugins/dayoff_calendar";
import { digit } from "../types/types";
// const calen = require("../plugins/dayoff_calendar");

// Writing the archive file is idempotent per year-month, so a repeated request
// must not write it again:
//  - while a write for the same month is running, later requests wait for that
//    same write and share its result;
//  - after a write succeeds, requests for the same month within DEDUPE_WINDOW_MS
//    get 200 without writing again. Failures are not remembered, so a retry
//    after a failure writes again.
// The window is short on purpose: the file reflects the leave data at write
// time, so a real reload a few seconds later should still refresh it.
const DEFAULT_DEDUPE_WINDOW_MS = 5000;
const inFlight = new Map<string, Promise<void>>();
const lastWritten = new Map<string, number>();

function dedupeWindowMs(): number {
    const raw = process.env.CALENDAR_DEDUPE_WINDOW_MS;
    const parsed = raw === undefined ? NaN : Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_DEDUPE_WINDOW_MS;
}

/** Write the archive for year/month once; throws if the write fails. */
async function writeArchiveOnce(year: number, month: number, sqlPlugin: sql, log: logger): Promise<void> {
    const key = `${year}-${month}`;
    const running = inFlight.get(key);
    if (running) {
        log.logFormat(`Calendar ${key} is already being written; sharing that write.`);
        return running;
    }
    const doneAt = lastWritten.get(key);
    if (doneAt !== undefined && Date.now() - doneAt < dedupeWindowMs()) {
        log.logFormat(`Calendar ${key} was written moments ago; skipping duplicate write.`);
        return;
    }
    const write = (async () => {
        try {
            await main(year, month, sqlPlugin);
            lastWritten.set(key, Date.now());
        } finally {
            inFlight.delete(key);
        }
    })();
    inFlight.set(key, write);
    return write;
}


module.exports = async function utils(sqlPlugin:sql,log:logger,mailer:mailer,req:Request,res:Response):Promise<void>{
    const dataReceived:{[key:string]:any} = req.body;

    const account = dataReceived["account"] as string;
    const cookie = dataReceived["cookie"] as string;
    const year = dataReceived["year"] as digit;
    const month = dataReceived["month"] as digit;

    if(!valid(dataReceived,["account","cookie","year","month"])){
        res.sendStatus(400);
        return;
    }
    
    let ret = sqlPlugin.checkHash(account,cookie);
    if (ret==null||ret["accountType"]=="employee"){
        res.sendStatus(403);
        return;
    }
    log.logFormat(`${account} is requesting a calendar.`);
    try {
        await writeArchiveOnce(parseInt(`${year}`),parseInt(`${month}`),sqlPlugin,log);
        log.logFormat(`Calendar has generated. Sending File /app/calendars/${year}-${month}calendar.xlsx...`);
        res.sendStatus(200);
    } catch (e) {
        log.logFormat(`Failed to generate calendar /app/calendars/${year}-${month}calendar.xlsx: ${String(e)}`);
        res.sendStatus(500);
    }
    // res.download(`/app/calendars/${year}-${month}calendar.xlsx`,`${year}-${month}calendar.xlsx`);
}