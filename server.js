'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const API_KEY = process.env.CALENDAR_API_KEY || '';
const PUBLIC_ROOT = path.resolve(__dirname);
const DATA_DIR = path.join(PUBLIC_ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'calendar-data.json');

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
};

const VALID_GRID_IDS = new Set([
    'nov-29', 'nov-30',
    ...Array.from({ length: 31 }, (_, i) => `dec-${i + 1}`),
    'jan-1', 'jan-2',
]);

const sseClients = new Set();
const mcpSessions = new Set();

/**
 * Ensures the data directory exists and loads persisted calendar/task data.
 */
function loadStore() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(DATA_FILE)) {
        const initial = { events: [], tasks: [] };
        saveStore(initial);
        return initial;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        return {
            events: Array.isArray(parsed.events) ? parsed.events : [],
            tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        };
    } catch {
        return { events: [], tasks: [] };
    }
}

/**
 * Atomically writes the store to disk.
 */
function saveStore(data) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = `${DATA_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
}

let store = loadStore();

/**
 * Broadcasts state changes to all connected SSE browser clients.
 */
function broadcastUpdate(reason) {
    const payload = `event: update\ndata: ${JSON.stringify({
        reason,
        events: store.events,
        tasks: store.tasks,
        timestamp: new Date().toISOString(),
    })}\n\n`;
    for (const res of sseClients) {
        try {
            res.write(payload);
        } catch {
            sseClients.delete(res);
        }
    }
}

/**
 * Normalizes flexible date strings ("2026-11-29", "Nov 29", "2026-12-12", "Jan 1", "jan-1")
 * across the full 35-cell grid (Nov 29–30, Dec 1–31, Jan 1–2) into { dateId, isoDate }.
 */
function normalizeDateInput(input) {
    if (!input || typeof input !== 'string') {
        return null;
    }
    const raw = input.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!raw) return null;

    if (VALID_GRID_IDS.has(raw)) {
        const [mon, dayStr] = raw.split('-');
        const day = Number(dayStr);
        const year = mon === 'jan' ? 2027 : 2026;
        const monthNum = mon === 'nov' ? '11' : mon === 'jan' ? '01' : '12';
        return {
            dateId: raw,
            isoDate: `${year}-${monthNum}-${String(day).padStart(2, '0')}`,
        };
    }

    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:t.*)?$/.exec(raw);
    if (isoMatch) {
        const month = Number(isoMatch[2]);
        const day = Number(isoMatch[3]);
        if (month === 11 && (day === 29 || day === 30)) {
            return normalizeDateInput(`nov-${day}`);
        }
        if (month === 12 && day >= 1 && day <= 31) {
            return normalizeDateInput(`dec-${day}`);
        }
        if (month === 1 && (day === 1 || day === 2)) {
            return normalizeDateInput(`jan-${day}`);
        }
        const dateOnly = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
        return { dateId: dateOnly, isoDate: dateOnly };
    }

    const cleaned = raw
        .replace(/,/g, ' ')
        .replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/g, '$1')
        .replace(/\b202[67]\b/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    const monthFirst = /^(nov|november|dec|december|jan|january)?\s*[-/]?\s*(\d{1,2})$/.exec(cleaned);
    const dayFirst = /^(\d{1,2})\s*[-/]?\s*(nov|november|dec|december|jan|january)$/.exec(cleaned);
    const monWord = (monthFirst && monthFirst[1]) || (dayFirst && dayFirst[2]) || 'dec';
    const dayNum = monthFirst ? Number(monthFirst[2]) : dayFirst ? Number(dayFirst[1]) : NaN;
    if (!Number.isNaN(dayNum) && dayNum >= 1 && dayNum <= 31) {
        const mon = monWord.startsWith('nov') ? 'nov' : monWord.startsWith('jan') ? 'jan' : 'dec';
        const candidateId = `${mon}-${dayNum}`;
        if (VALID_GRID_IDS.has(candidateId)) {
            return normalizeDateInput(candidateId);
        }
        const year = mon === 'jan' ? 2027 : 2026;
        const monthNum = mon === 'nov' ? '11' : mon === 'jan' ? '01' : '12';
        return {
            dateId: candidateId,
            isoDate: `${year}-${monthNum}-${String(dayNum).padStart(2, '0')}`,
        };
    }

    return { dateId: raw, isoDate: raw };
}

const VALID_EVENT_COLORS = new Set(['blue', 'green', 'teal', 'yellow', 'red', 'purple', 'pink']);

const EVENT_COLOR_RULES = [
    ['red', /\b(urgent|asap|important|deadline|due|blocker|blockers|escalation|incident|on-call|on call|release|deploy|deployment|launch|hotfix|critical|outage|holiday|exam|midterm|final|quiz|interview|doctor|dentist|hospital|clinic|medical|checkup|therapy|emergency|bill|bills|rent|tax|payment|invoice|submit|submission)\b/],
    ['pink', /\b(movie|movies|cinema|film|imax|theatrical|avengers|dune|show|series|episode|watch|netflix|concert|gig|music|festival|game|gaming|party|dinner|date|birthday|wedding|anniversary|hangout|outing|club|theater|theatre)\b/],
    ['teal', /\b(travel|trip|flight|train|bus|metro|cab|uber|ola|drive|commute|airport|station|hotel|vacation|itinerary)\b/],
    ['green', /\b(qa|test|testing|integration|bug|bugs|bugfix|debug|fix|fixes|verify|verification|audit|security|devops|ops|monitor|gym|workout|exercise|run|running|jog|yoga|swim|cycling|walk|hike|sport|match|errand|groceries|grocery|shopping|market)\b/],
    ['yellow', /\b(planning|plan|stand-up|standup|meeting|coordination|sync|weekly review|preparation|documentation|docs|backlog|allocation|ownership|retro|retrospective|grooming|study|class|lecture|course|workshop|seminar|homework|assignment|tutorial|read|reading|book|learn|practice|revision|lunch|breakfast|brunch|coffee|tea|cafe|snack|meal|cook|journal)\b/],
    ['purple', /\b(client|demo|showcase|feedback|stakeholder|kickoff|monthly close|roadmap|presentation|customer)\b/],
    ['blue', /\b(software|development|develop|feature|deep work|coding|code|architecture|implementation|refactor|programming|mentoring|mentor|work|office)\b/],
];

const TASK_PRIORITY_RULES = [
    ['high', /\b(urgent|asap|important|critical|deadline|due|blocker|blockers|release|deploy|delivery|scope|bug|bugs|hotfix|client|escalation|incident|fix)\b/],
    ['low', /\b(optional|whenever|someday|check|browse|read|reading|casual|holiday|minor|later)\b/],
];

function matchCategoryRule(text, rules, fallback) {
    const normalized = (text || '').toLowerCase();
    for (const [value, pattern] of rules) {
        if (pattern.test(normalized)) return value;
    }
    return fallback;
}

function inferEventColor(title, notes = '') {
    const fromTitle = matchCategoryRule(title, EVENT_COLOR_RULES, '');
    return fromTitle || matchCategoryRule(notes, EVENT_COLOR_RULES, 'blue');
}

function inferTaskPriority(title, notes = '') {
    const fromTitle = matchCategoryRule(title, TASK_PRIORITY_RULES, '');
    return fromTitle || matchCategoryRule(notes, TASK_PRIORITY_RULES, 'medium');
}

function getDefaultTodayDateInput() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function normalizeEventColor(color, title = '', notes = '') {
    const c = String(color || '').trim().toLowerCase();
    if (!c || c === 'auto') {
        return inferEventColor(title, notes);
    }
    return VALID_EVENT_COLORS.has(c) ? c : inferEventColor(title, notes);
}

function normalizeTaskPriority(priority, title = '', notes = '') {
    const p = String(priority || '').trim().toLowerCase();
    if (p === 'low' || p === 'medium' || p === 'high') {
        return p;
    }
    return inferTaskPriority(title, notes);
}

/**
 * Shared calendar & task service operations used by both REST API and MCP tools.
 */
const calendarService = {
    listEvents(filter = {}) {
        let items = [...store.events];
        if (filter.date || filter.dateId) {
            const norm = normalizeDateInput(filter.date || filter.dateId);
            if (norm) {
                items = items.filter((e) => e.dateId === norm.dateId || e.date === norm.isoDate);
            }
        }
        return { events: items };
    },

    scheduleEvent({ date, dateId, title, time = '', notes = '', color = 'auto' }) {
        const cleanTitle = typeof title === 'string' ? title.trim() : '';
        if (!cleanTitle) {
            throw Object.assign(new Error('Event title is required'), { statusCode: 400 });
        }
        const norm = normalizeDateInput(date || dateId || getDefaultTodayDateInput());
        if (!norm) {
            throw Object.assign(new Error('Valid date is required (e.g. "2026-12-15" or "dec-15")'), { statusCode: 400 });
        }
        const cleanNotes = typeof notes === 'string' ? notes.trim() : '';
        const event = {
            id: `ev_${crypto.randomUUID().slice(0, 8)}`,
            dateId: norm.dateId,
            date: norm.isoDate,
            title: cleanTitle,
            time: typeof time === 'string' ? time.trim() : '',
            notes: cleanNotes,
            color: normalizeEventColor(color, cleanTitle, cleanNotes),
            createdAt: new Date().toISOString(),
        };
        store.events.push(event);
        saveStore(store);
        broadcastUpdate('event_created');
        return { event };
    },

    updateEvent(id, patch = {}) {
        const idx = store.events.findIndex((e) => e.id === id);
        if (idx === -1) {
            throw Object.assign(new Error(`Event "${id}" not found`), { statusCode: 404 });
        }
        const current = store.events[idx];
        const next = { ...current };
        if (typeof patch.title === 'string' && patch.title.trim()) {
            next.title = patch.title.trim();
        }
        if (patch.date || patch.dateId) {
            const norm = normalizeDateInput(patch.date || patch.dateId);
            if (norm) {
                next.dateId = norm.dateId;
                next.date = norm.isoDate;
            }
        }
        if (typeof patch.time === 'string') next.time = patch.time.trim();
        if (typeof patch.notes === 'string') next.notes = patch.notes.trim();
        if (patch.color !== undefined) next.color = normalizeEventColor(patch.color, next.title, next.notes);
        next.updatedAt = new Date().toISOString();
        store.events[idx] = next;
        saveStore(store);
        broadcastUpdate('event_updated');
        return { event: next };
    },

    deleteEvent(id) {
        const idx = store.events.findIndex((e) => e.id === id);
        if (idx === -1) {
            throw Object.assign(new Error(`Event "${id}" not found`), { statusCode: 404 });
        }
        const [removed] = store.events.splice(idx, 1);
        saveStore(store);
        broadcastUpdate('event_deleted');
        return { deleted: true, id, event: removed };
    },

    listTasks(filter = {}) {
        let items = [...store.tasks];
        if (filter.completed !== undefined && filter.completed !== null && filter.completed !== '') {
            const want = filter.completed === true || filter.completed === 'true';
            items = items.filter((t) => Boolean(t.completed) === want);
        }
        if (filter.date || filter.dueDate || filter.dateId) {
            const norm = normalizeDateInput(filter.date || filter.dueDate || filter.dateId);
            if (norm) {
                items = items.filter((t) => t.dateId === norm.dateId || t.dueDate === norm.isoDate);
            }
        }
        return { tasks: items };
    },

    recolorEvents() {
        const updatedEvents = [];
        for (const ev of store.events) {
            const targetColor = inferEventColor(ev.title, ev.notes || '');
            if (ev.color !== targetColor) {
                ev.color = targetColor;
                ev.updatedAt = new Date().toISOString();
                updatedEvents.push(ev);
            }
        }
        if (updatedEvents.length > 0) {
            saveStore(store);
            broadcastUpdate('events_recolored');
        }
        return { updatedCount: updatedEvents.length, totalEvents: store.events.length, events: updatedEvents };
    },

    createTask({ title, dueDate = '', dateId = '', priority = 'auto', notes = '' }) {
        const cleanTitle = typeof title === 'string' ? title.trim() : '';
        if (!cleanTitle) {
            throw Object.assign(new Error('Task title is required'), { statusCode: 400 });
        }
        const cleanNotes = typeof notes === 'string' ? notes.trim() : '';
        const norm = (dueDate || dateId) ? normalizeDateInput(dueDate || dateId) : null;
        const cleanPriority = normalizeTaskPriority(priority, cleanTitle, cleanNotes);

        const task = {
            id: `tsk_${crypto.randomUUID().slice(0, 8)}`,
            title: cleanTitle,
            dateId: norm ? norm.dateId : '',
            dueDate: norm ? norm.isoDate : '',
            priority: cleanPriority,
            notes: cleanNotes,
            completed: false,
            createdAt: new Date().toISOString(),
        };
        store.tasks.push(task);
        saveStore(store);
        broadcastUpdate('task_created');
        return { task };
    },

    updateTask(id, patch = {}) {
        const idx = store.tasks.findIndex((t) => t.id === id);
        if (idx === -1) {
            throw Object.assign(new Error(`Task "${id}" not found`), { statusCode: 404 });
        }
        const current = store.tasks[idx];
        const next = { ...current };
        if (typeof patch.title === 'string' && patch.title.trim()) {
            next.title = patch.title.trim();
        }
        if (typeof patch.completed === 'boolean') {
            next.completed = patch.completed;
        } else if (patch.toggle === true) {
            next.completed = !current.completed;
        }
        if (patch.dueDate !== undefined || patch.dateId !== undefined) {
            const raw = patch.dueDate || patch.dateId;
            if (!raw) {
                next.dateId = '';
                next.dueDate = '';
            } else {
                const norm = normalizeDateInput(raw);
                if (norm) {
                    next.dateId = norm.dateId;
                    next.dueDate = norm.isoDate;
                }
            }
        }
        if (patch.priority !== undefined) {
            next.priority = normalizeTaskPriority(patch.priority, next.title, next.notes || '');
        }
        if (typeof patch.notes === 'string') next.notes = patch.notes.trim();
        next.updatedAt = new Date().toISOString();
        store.tasks[idx] = next;
        saveStore(store);
        broadcastUpdate('task_updated');
        return { task: next };
    },

    deleteTask(id) {
        const idx = store.tasks.findIndex((t) => t.id === id);
        if (idx === -1) {
            throw Object.assign(new Error(`Task "${id}" not found`), { statusCode: 404 });
        }
        const [removed] = store.tasks.splice(idx, 1);
        saveStore(store);
        broadcastUpdate('task_deleted');
        return { deleted: true, id, task: removed };
    },
};

const COLOR_GUIDE =
    'Work/category color (defaults to "auto"): pink = movies/cinema/shows/social, teal = travel/flights/trips/commute, red = urgent/blocker/release/deploy/on-call/deadline/medical, green = QA/testing/integration/bug-fix/fitness/errands, yellow = planning/stand-up/meeting/coordination/docs/backlog/study, purple = client demo/update/kickoff/roadmap, blue = coding/development/code review/deep work.';

const PRIORITY_GUIDE =
    'Task priority (defaults to "auto" based on work urgency): high (red) = urgent/blocker/release/client delivery/bug, medium (yellow) = planning/review/docs/mentoring, low (blue) = optional/admin/minor.';

const DATE_RANGE_GUIDE =
    'All 35 visible grid dates are supported & editable: Nov 29-30 ("nov-29", "2026-11-29", "Nov 30"), Dec 1-31 ("dec-1".."dec-31", "2026-12-01".."2026-12-31"), and Jan 1-2 ("jan-1", "2027-01-01", "Jan 2").';

const MCP_INSTRUCTIONS =
    `December Calendar MCP: ${DATE_RANGE_GUIDE} Use color="auto" (or omit) on schedule_event/update_event and priority="auto" (or omit) on create_task so items are automatically color-coded by work type. ${COLOR_GUIDE} ${PRIORITY_GUIDE} Use recolor_events to re-apply work category colors to existing events.`;

/**
 * MCP Tool definitions shared across tools/list and tools/call.
 */
const MCP_TOOLS = [
    {
        name: 'list_events',
        description: `List scheduled calendar events. Optionally filter by date. ${DATE_RANGE_GUIDE}`,
        inputSchema: {
            type: 'object',
            properties: {
                date: { type: 'string', description: 'Optional date filter e.g. "2026-11-29", "nov-29", "2026-12-15", "jan-1".' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'schedule_event',
        description: `Schedule a new event on any visible calendar date (including Nov 29-30, Dec 1-31, Jan 1-2). ${COLOR_GUIDE}`,
        inputSchema: {
            type: 'object',
            required: ['date', 'title'],
            properties: {
                date: { type: 'string', description: 'Date e.g. "nov-29", "Nov 30", "2026-12-15", "jan-1", "2027-01-02".' },
                title: { type: 'string', description: 'Event title shown on the calendar.' },
                time: { type: 'string', description: 'Optional time string, e.g. "7:30 PM".' },
                color: { type: 'string', enum: ['auto', 'blue', 'green', 'teal', 'yellow', 'red', 'purple', 'pink'], description: COLOR_GUIDE },
                notes: { type: 'string', description: 'Optional notes.' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'update_event',
        description: `Update an existing scheduled calendar event by its ID. Pass color="auto" to recalculate color by work type. ${COLOR_GUIDE}`,
        inputSchema: {
            type: 'object',
            required: ['id'],
            properties: {
                id: { type: 'string', description: 'Event ID (from list_events).' },
                date: { type: 'string', description: 'New date.' },
                title: { type: 'string', description: 'New title.' },
                time: { type: 'string', description: 'New time.' },
                color: { type: 'string', enum: ['auto', 'blue', 'green', 'teal', 'yellow', 'red', 'purple', 'pink'], description: COLOR_GUIDE },
                notes: { type: 'string', description: 'New notes.' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'recolor_events',
        description: 'Re-apply automatic work and activity category colors across all scheduled calendar events.',
        inputSchema: {
            type: 'object',
            properties: {},
            additionalProperties: false,
        },
    },
    {
        name: 'delete_event',
        description: 'Delete a scheduled calendar event by its ID.',
        inputSchema: {
            type: 'object',
            required: ['id'],
            properties: {
                id: { type: 'string', description: 'Event ID to remove.' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'list_tasks',
        description: 'List tasks in the Tasks tab, optionally filtered by completion status or due date.',
        inputSchema: {
            type: 'object',
            properties: {
                completed: { type: 'boolean', description: 'Filter by completed status.' },
                dueDate: { type: 'string', description: 'Filter by due date (e.g. "2026-12-12" or "dec-12").' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'create_task',
        description: `Create a new task in the calendar Tasks list. ${PRIORITY_GUIDE}`,
        inputSchema: {
            type: 'object',
            required: ['title'],
            properties: {
                title: { type: 'string', description: 'Task title.' },
                dueDate: { type: 'string', description: 'Optional due date, e.g. "2026-12-12" or "dec-12".' },
                priority: { type: 'string', enum: ['auto', 'low', 'medium', 'high'], description: PRIORITY_GUIDE },
                notes: { type: 'string', description: 'Optional task notes.' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'toggle_task',
        description: 'Mark a task completed or incomplete (or toggle its state).',
        inputSchema: {
            type: 'object',
            required: ['id'],
            properties: {
                id: { type: 'string', description: 'Task ID (from list_tasks).' },
                completed: { type: 'boolean', description: 'Explicit completion status; omit to toggle.' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'delete_task',
        description: 'Delete a task by its ID.',
        inputSchema: {
            type: 'object',
            required: ['id'],
            properties: {
                id: { type: 'string', description: 'Task ID to delete.' },
            },
            additionalProperties: false,
        },
    },
];

function executeMcpTool(name, args = {}) {
    switch (name) {
        case 'list_events':
            return calendarService.listEvents(args);
        case 'schedule_event':
            return calendarService.scheduleEvent(args);
        case 'update_event':
            return calendarService.updateEvent(args.id, args);
        case 'recolor_events':
            return calendarService.recolorEvents();
        case 'delete_event':
            return calendarService.deleteEvent(args.id);
        case 'list_tasks':
            return calendarService.listTasks(args);
        case 'create_task':
            return calendarService.createTask(args);
        case 'toggle_task':
            return calendarService.updateTask(args.id, {
                completed: typeof args.completed === 'boolean' ? args.completed : undefined,
                toggle: typeof args.completed !== 'boolean',
            });
        case 'delete_task':
            return calendarService.deleteTask(args.id);
        default:
            throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
    }
}

/**
 * Generates an OpenAPI 3.1.0 schema dynamically pointing to the current request host.
 */
function buildOpenApiSpec(req) {
    const protoHeader = (req.headers['x-forwarded-proto'] || '').toString().split(',')[0].trim();
    const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).toString().split(',')[0].trim();
    const proto = protoHeader || (hostHeader.includes('localhost') || hostHeader.startsWith('127.') ? 'http' : 'https');
    const baseUrl = `${proto}://${hostHeader}`;

    const spec = {
        openapi: '3.1.0',
        info: {
            title: 'December Calendar & Tasks API',
            version: '1.0.0',
            description: 'Control the December Calendar app from ChatGPT: view, schedule, update, and delete events and tasks with live UI sync.',
        },
        servers: [{ url: baseUrl }],
        paths: {
            '/api/state': {
                get: {
                    operationId: 'getCalendarState',
                    summary: 'Get all scheduled events and tasks',
                    responses: {
                        '200': { description: 'All events and tasks', content: { 'application/json': { schema: { type: 'object' } } } },
                    },
                },
            },
            '/api/events': {
                get: {
                    operationId: 'listEvents',
                    summary: 'List scheduled events',
                    parameters: [
                        { name: 'date', in: 'query', required: false, schema: { type: 'string' }, description: 'Filter by date e.g. 2026-12-10 or dec-10' },
                    ],
                    responses: { '200': { description: 'List of events' } },
                },
                post: {
                    operationId: 'scheduleEvent',
                    summary: 'Schedule a new calendar event',
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['date', 'title'],
                                    properties: {
                                        date: { type: 'string', description: 'Date like 2026-12-15 or dec-15' },
                                        title: { type: 'string', description: 'Event title' },
                                        time: { type: 'string', description: 'Optional time e.g. 7:30 PM' },
                                        color: { type: 'string', enum: ['auto', 'blue', 'green', 'teal', 'yellow', 'red', 'purple', 'pink'], description: COLOR_GUIDE },
                                        notes: { type: 'string', description: 'Optional notes' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { '201': { description: 'Created event' } },
                },
            },
            '/api/events/recolor': {
                post: {
                    operationId: 'recolorEvents',
                    summary: 'Re-apply automatic work category colors to existing events',
                    responses: { '200': { description: 'Recolored events summary' } },
                },
            },
            '/api/events/{id}': {
                patch: {
                    operationId: 'updateEvent',
                    summary: 'Update an existing event',
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        date: { type: 'string' },
                                        title: { type: 'string' },
                                        time: { type: 'string' },
                                        color: { type: 'string', enum: ['auto', 'blue', 'green', 'teal', 'yellow', 'red', 'purple', 'pink'], description: COLOR_GUIDE },
                                        notes: { type: 'string' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { '200': { description: 'Updated event' } },
                },
                delete: {
                    operationId: 'deleteEvent',
                    summary: 'Delete a scheduled event',
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { '200': { description: 'Deleted confirmation' } },
                },
            },
            '/api/tasks': {
                get: {
                    operationId: 'listTasks',
                    summary: 'List tasks',
                    parameters: [
                        { name: 'completed', in: 'query', required: false, schema: { type: 'boolean' } },
                        { name: 'date', in: 'query', required: false, schema: { type: 'string' } },
                    ],
                    responses: { '200': { description: 'List of tasks' } },
                },
                post: {
                    operationId: 'createTask',
                    summary: 'Create a new task',
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['title'],
                                    properties: {
                                        title: { type: 'string' },
                                        dueDate: { type: 'string', description: 'Optional due date e.g. 2026-12-12 or dec-12' },
                                        priority: { type: 'string', enum: ['auto', 'low', 'medium', 'high'], description: PRIORITY_GUIDE },
                                        notes: { type: 'string' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { '201': { description: 'Created task' } },
                },
            },
            '/api/tasks/{id}': {
                patch: {
                    operationId: 'updateTask',
                    summary: 'Update or toggle completion on a task',
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        title: { type: 'string' },
                                        completed: { type: 'boolean' },
                                        dueDate: { type: 'string' },
                                        priority: { type: 'string', enum: ['auto', 'low', 'medium', 'high'], description: PRIORITY_GUIDE },
                                        notes: { type: 'string' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { '200': { description: 'Updated task' } },
                },
                delete: {
                    operationId: 'deleteTask',
                    summary: 'Delete a task',
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { '200': { description: 'Deleted confirmation' } },
                },
            },
        },
    };

    if (API_KEY) {
        spec.components = {
            securitySchemes: {
                bearerAuth: { type: 'http', scheme: 'bearer' },
            },
        };
        spec.security = [{ bearerAuth: [] }];
    }

    return spec;
}

function setCorsHeaders(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, Mcp-Session-Id, MCP-Protocol-Version, Accept');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
    setCorsHeaders(res);
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
    res.end(JSON.stringify(data));
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > 1024 * 1024) {
                reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch {
                reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
            }
        });
        req.on('error', reject);
    });
}

function isAuthorized(req) {
    if (!API_KEY) return true;
    const auth = (req.headers.authorization || '').toString();
    const xKey = (req.headers['x-api-key'] || '').toString();
    if (auth.startsWith('Bearer ') && auth.slice(7).trim() === API_KEY) return true;
    if (xKey === API_KEY) return true;
    return false;
}

function handleRpcMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || !msg.method) {
        return {
            jsonrpc: '2.0',
            id: msg && msg.id !== undefined ? msg.id : null,
            error: { code: -32600, message: 'Invalid Request' },
        };
    }

    const isNotification = msg.id === undefined || msg.id === null;
    if (msg.method === 'notifications/initialized' || msg.method.startsWith('notifications/')) {
        return null;
    }

    const reply = (result) => (isNotification ? null : { jsonrpc: '2.0', id: msg.id, result });
    const fail = (code, message) => (isNotification ? null : { jsonrpc: '2.0', id: msg.id, error: { code, message } });

    try {
        switch (msg.method) {
            case 'initialize': {
                const requestedVersion = msg.params && msg.params.protocolVersion;
                return reply({
                    protocolVersion: requestedVersion || '2025-03-26',
                    capabilities: {
                        tools: { listChanged: false },
                    },
                    serverInfo: {
                        name: 'december-calendar-mcp',
                        version: '1.0.0',
                    },
                    instructions: MCP_INSTRUCTIONS,
                });
            }
            case 'ping':
                return reply({});
            case 'tools/list':
                return reply({ tools: MCP_TOOLS });
            case 'tools/call': {
                const { name, arguments: toolArgs = {} } = msg.params || {};
                if (!name) return fail(-32602, 'Tool name is required');
                try {
                    const result = executeMcpTool(name, toolArgs);
                    return reply({
                        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
                        structuredContent: result,
                        isError: false,
                    });
                } catch (err) {
                    if (err.code === -32601) return fail(-32601, err.message);
                    return reply({
                        content: [{ type: 'text', text: err.message }],
                        isError: true,
                    });
                }
            }
            default:
                return fail(-32601, `Method not found: ${msg.method}`);
        }
    } catch (err) {
        return fail(-32603, err.message || 'Internal error');
    }
}

async function handleMcpRequest(req, res) {
    if (!isAuthorized(req)) {
        return sendJson(res, 401, { error: 'Unauthorized' });
    }

    if (req.method === 'GET') {
        const accept = (req.headers.accept || '').toString();
        if (accept.includes('text/event-stream')) {
            setCorsHeaders(res);
            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive',
            });
            res.write(': mcp stream connected\n\n');
            const timer = setInterval(() => {
                try {
                    res.write(': ping\n\n');
                } catch {
                    clearInterval(timer);
                }
            }, 25000);
            req.on('close', () => clearInterval(timer));
            return;
        }
        return sendJson(res, 200, {
            name: 'december-calendar-mcp',
            version: '1.0.0',
            transport: 'streamable-http',
            endpoint: '/mcp',
            tools: MCP_TOOLS.map((t) => t.name),
        });
    }

    if (req.method === 'DELETE') {
        const sid = req.headers['mcp-session-id'];
        if (sid) mcpSessions.delete(String(sid));
        setCorsHeaders(res);
        res.writeHead(204);
        res.end();
        return;
    }

    if (req.method !== 'POST') {
        return sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    const body = await readJsonBody(req);
    const messages = Array.isArray(body) ? body : [body];
    const isInit = messages.some((m) => m && m.method === 'initialize');
    const sessionId = req.headers['mcp-session-id']
        ? String(req.headers['mcp-session-id'])
        : (isInit ? crypto.randomUUID() : undefined);

    if (sessionId) mcpSessions.add(sessionId);
    const headers = sessionId ? { 'Mcp-Session-Id': sessionId } : {};

    const responses = messages.map(handleRpcMessage).filter(Boolean);
    if (responses.length === 0) {
        setCorsHeaders(res);
        res.writeHead(202, headers);
        res.end();
        return;
    }

    return sendJson(res, 200, Array.isArray(body) ? responses : responses[0], headers);
}

async function handleApiRequest(req, res, url) {
    const pathname = url.pathname;

    if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
            ok: true,
            eventsCount: store.events.length,
            tasksCount: store.tasks.length,
            authRequired: Boolean(API_KEY),
            serverTime: new Date().toISOString(),
        });
    }

    if (!isAuthorized(req)) {
        return sendJson(res, 401, { error: 'Unauthorized: provide Bearer token or X-API-Key' });
    }

    if (pathname === '/api/stream' && req.method === 'GET') {
        setCorsHeaders(res);
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
        });
        res.write(`event: update\ndata: ${JSON.stringify({
            reason: 'connected',
            events: store.events,
            tasks: store.tasks,
            timestamp: new Date().toISOString(),
        })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
    }

    if (pathname === '/api/state' && req.method === 'GET') {
        return sendJson(res, 200, { events: store.events, tasks: store.tasks });
    }

    if (pathname === '/api/events') {
        if (req.method === 'GET') {
            return sendJson(res, 200, calendarService.listEvents({
                date: url.searchParams.get('date') || undefined,
                dateId: url.searchParams.get('dateId') || undefined,
            }));
        }
        if (req.method === 'POST') {
            const body = await readJsonBody(req);
            return sendJson(res, 201, calendarService.scheduleEvent(body));
        }
    }

    if (pathname === '/api/events/recolor' && req.method === 'POST') {
        return sendJson(res, 200, calendarService.recolorEvents());
    }

    const eventMatch = /^\/api\/events\/([^/]+)$/.exec(pathname);
    if (eventMatch) {
        const id = decodeURIComponent(eventMatch[1]);
        if (req.method === 'PATCH') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, calendarService.updateEvent(id, body));
        }
        if (req.method === 'DELETE') {
            return sendJson(res, 200, calendarService.deleteEvent(id));
        }
    }

    if (pathname === '/api/tasks') {
        if (req.method === 'GET') {
            return sendJson(res, 200, calendarService.listTasks({
                completed: url.searchParams.get('completed'),
                date: url.searchParams.get('date') || url.searchParams.get('dueDate') || undefined,
            }));
        }
        if (req.method === 'POST') {
            const body = await readJsonBody(req);
            return sendJson(res, 201, calendarService.createTask(body));
        }
    }

    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
    if (taskMatch) {
        const id = decodeURIComponent(taskMatch[1]);
        if (req.method === 'PATCH') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, calendarService.updateTask(id, body));
        }
        if (req.method === 'DELETE') {
            return sendJson(res, 200, calendarService.deleteTask(id));
        }
    }

    return sendJson(res, 404, { error: 'API endpoint not found' });
}

function serveStaticFile(req, res, url) {
    let relPath = decodeURIComponent(url.pathname);
    if (relPath === '/') relPath = '/index.html';

    // Block access to server source, data directory, or hidden files
    const blocked = new Set(['/server.js', '/package.json', '/start.sh', '/README.md']);
    if (blocked.has(relPath) || relPath.startsWith('/data/') || relPath.startsWith('/.')) {
        res.writeHead(404);
        res.end('Not Found');
        return;
    }

    const targetPath = path.resolve(PUBLIC_ROOT, `.${relPath}`);
    if (targetPath !== PUBLIC_ROOT && !targetPath.startsWith(PUBLIC_ROOT + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
    }

    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
    }

    const ext = path.extname(targetPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': contentType };
    if (ext === '.html' || relPath === '/sw.js' || relPath === '/manifest.webmanifest') {
        headers['Cache-Control'] = 'no-cache';
    }
    res.writeHead(200, headers);
    fs.createReadStream(targetPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
    try {
        if (req.method === 'OPTIONS') {
            setCorsHeaders(res);
            res.writeHead(204);
            res.end();
            return;
        }

        const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

        if (url.pathname === '/openapi.json' && req.method === 'GET') {
            return sendJson(res, 200, buildOpenApiSpec(req));
        }
        if (url.pathname === '/mcp') {
            return await handleMcpRequest(req, res);
        }
        if (url.pathname.startsWith('/api/')) {
            return await handleApiRequest(req, res, url);
        }
        return serveStaticFile(req, res, url);
    } catch (err) {
        const status = err.statusCode || 500;
        return sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
});

// Keep SSE connections alive through proxies/tunnels
setInterval(() => {
    for (const res of sseClients) {
        try {
            res.write(': ping\n\n');
        } catch {
            sseClients.delete(res);
        }
    }
}, 25000).unref();

server.listen(PORT, HOST, () => {
    console.log(`Calendar server listening on http://${HOST}:${PORT}`);
    console.log(`OpenAPI spec: http://localhost:${PORT}/openapi.json`);
    console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
});
