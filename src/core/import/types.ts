/** Shared types of the route import pipeline (`src/core/import/`). */
import type { Voyage, Waypoint } from '../voyage';

/** How well the reader of a format is backed by documentation. */
export type FormatBasis = 'spec' | 'manual' | 'open-source' | 'heuristic';

export interface SkippedLine {
    /** 1-based line / row / element number, 0 = whole file */
    line: number;
    text: string;
    error: string;
}

/** One route found in a file. */
export interface ImportedRoute {
    name?: string;
    waypoints: Waypoint[];
    /** Departure from the first waypoint, UTC ms, when the file has one */
    etd?: number;
    /**
     * Where the timing / speeds came from, e.g. 'schedule "Plan" (manual)'. Shown to the user so
     * they know which of several schedules was used.
     */
    timingSource?: string;
}

export interface ImportOutcome {
    ok: boolean;
    /** Human-readable format label, e.g. "RTZ 1.1", "GPX 1.1 (route)", "Table (CSV ;)" */
    format: string;
    basis: FormatBasis;
    /** Routes in the file (several for multi-route GPX/KML/GeoJSON/NMEA). Empty when !ok. */
    routes: ImportedRoute[];
    /** Non-fatal notes about the file as a whole (not per route). */
    notes: string[];
    /** Lines / elements that were skipped. */
    skipped: SkippedLine[];
    /** Set when !ok: what went wrong and what the user can do. */
    error?: string;
    /** For tables: the parsed table and the inferred column mapping (editable in the preview). */
    table?: TableModel;
    /** A whole voyage (exchange JSON) — handled by the caller instead of the route preview. */
    voyage?: Voyage;
    /** Text that may be a voyage-link token; the caller decodes it (async, needs deflate). */
    linkToken?: string;
}

export type ColumnRole =
    | 'ignore'
    | 'no'
    | 'name'
    | 'latlon'
    | 'lat'
    | 'lon'
    | 'latDeg'
    | 'latMin'
    | 'latSec'
    | 'latHemi'
    | 'lonDeg'
    | 'lonMin'
    | 'lonSec'
    | 'lonHemi'
    | 'speed'
    | 'leg'
    | 'stay';

export interface TableData {
    /** All rows of the file, cells trimmed; decimal commas are NOT yet converted */
    rows: string[][];
    /** ',' ';' '\t' '|' or 'fixed' (fixed-width columns) or 'xlsx' */
    delimiter: string;
    /** Numbers use a decimal comma ("51,98") */
    decimalComma: boolean;
    /** Index of the header row in `rows`, -1 = none */
    headerRow: number;
    columnCount: number;
}

export interface ColumnMapping {
    roles: ColumnRole[];
    /**
     * Per-row speed / leg type describe the leg FROM this row's waypoint to the next ('from',
     * this plugin's convention) or the leg arriving AT it ('to', RTZ / JRC convention: the first
     * row has none).
     */
    legOf: 'from' | 'to';
}

export interface TableModel {
    data: TableData;
    mapping: ColumnMapping;
    /** 0..1: share of candidate rows that gave a valid position, reduced when columns were guessed */
    confidence: number;
}
