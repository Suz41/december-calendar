// Zero-dependency Supabase Edge Function for December Calendar & Tasks API + MCP + OpenAPI 3.1

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '');
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const API_KEY = Deno.env.get('CALENDAR_API_KEY') ?? '';

const VALID_GRID_IDS = new Set([
  'nov-29',
  'nov-30',
  ...Array.from({ length: 31 }, (_, i) => `dec-${i + 1}`),
  'jan-1',
  'jan-2',
]);

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key, Mcp-Session-Id, MCP-Protocol-Version, Accept',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
};

function jsonResponse(status: number, data: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

function isAuthorized(req: Request): boolean {
  if (!API_KEY) return true;
  const auth = req.headers.get('authorization') ?? '';
  const xKey = req.headers.get('x-api-key') ?? '';
  if (auth.startsWith('Bearer ') && auth.slice(7).trim() === API_KEY) return true;
  if (xKey === API_KEY) return true;
  return false;
}

function normalizeDateInput(input: unknown): { dateId: string; isoDate: string } | null {
  if (!input || typeof input !== 'string') return null;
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

async function pgRequest<T>(tableAndQuery: string, init: RequestInit = {}): Promise<T> {
  const url = `${SUPABASE_URL}/rest/v1/${tableAndQuery}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw Object.assign(new Error(`Database error (${res.status}): ${text}`), { statusCode: 500 });
  }
  return (text ? JSON.parse(text) : null) as T;
}

interface EventRow {
  id: string;
  date_id: string;
  date: string;
  title: string;
  time: string;
  notes: string;
  color?: string;
  created_at: string;
  updated_at?: string | null;
}

interface TaskRow {
  id: string;
  title: string;
  date_id: string;
  due_date: string;
  priority: string;
  notes: string;
  completed: boolean;
  created_at: string;
  updated_at?: string | null;
}

const VALID_EVENT_COLORS = new Set(['blue', 'green', 'teal', 'yellow', 'red', 'purple', 'pink']);

const EVENT_COLOR_RULES: Array<[string, RegExp]> = [
  ['red', /\b(urgent|asap|important|deadline|due|blocker|blockers|escalation|incident|on-call|on call|release|deploy|deployment|launch|hotfix|critical|outage|holiday|exam|midterm|final|quiz|interview|doctor|dentist|hospital|clinic|medical|checkup|therapy|emergency|bill|bills|rent|tax|payment|invoice|submit|submission)\b/],
  ['pink', /\b(movie|movies|cinema|film|imax|theatrical|avengers|dune|show|series|episode|watch|netflix|concert|gig|music|festival|game|gaming|party|dinner|date|birthday|wedding|anniversary|hangout|outing|club|theater|theatre)\b/],
  ['teal', /\b(travel|trip|flight|train|bus|metro|cab|uber|ola|drive|commute|airport|station|hotel|vacation|itinerary)\b/],
  ['green', /\b(qa|test|testing|integration|bug|bugs|bugfix|debug|fix|fixes|verify|verification|audit|security|devops|ops|monitor|gym|workout|exercise|run|running|jog|yoga|swim|cycling|walk|hike|sport|match|errand|groceries|grocery|shopping|market)\b/],
  ['yellow', /\b(planning|plan|stand-up|standup|meeting|coordination|sync|weekly review|preparation|documentation|docs|backlog|allocation|ownership|retro|retrospective|grooming|study|class|lecture|course|workshop|seminar|homework|assignment|tutorial|read|reading|book|learn|practice|revision|lunch|breakfast|brunch|coffee|tea|cafe|snack|meal|cook|journal)\b/],
  ['purple', /\b(client|demo|showcase|feedback|stakeholder|kickoff|monthly close|roadmap|presentation|customer)\b/],
  ['blue', /\b(software|development|develop|feature|deep work|coding|code|architecture|implementation|refactor|programming|mentoring|mentor|work|office)\b/],
];

const TASK_PRIORITY_RULES: Array<[string, RegExp]> = [
  ['high', /\b(urgent|asap|important|critical|deadline|due|blocker|blockers|release|deploy|delivery|scope|bug|bugs|hotfix|client|escalation|incident|fix)\b/],
  ['low', /\b(optional|whenever|someday|check|browse|read|reading|casual|holiday|minor|later)\b/],
];

function matchCategoryRule(text: string, rules: Array<[string, RegExp]>, fallback: string): string {
  const normalized = (text || '').toLowerCase();
  for (const [value, pattern] of rules) {
    if (pattern.test(normalized)) return value;
  }
  return fallback;
}

function inferEventColor(title: string, notes = ''): string {
  const fromTitle = matchCategoryRule(title, EVENT_COLOR_RULES, '');
  return fromTitle || matchCategoryRule(notes, EVENT_COLOR_RULES, 'blue');
}

function inferTaskPriority(title: string, notes = ''): string {
  const fromTitle = matchCategoryRule(title, TASK_PRIORITY_RULES, '');
  return fromTitle || matchCategoryRule(notes, TASK_PRIORITY_RULES, 'medium');
}

function getDefaultTodayDateInput(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function normalizeEventColor(color: unknown, title = '', notes = ''): string {
  const c = String(color ?? '').trim().toLowerCase();
  if (!c || c === 'auto') {
    return inferEventColor(title, notes);
  }
  return VALID_EVENT_COLORS.has(c) ? c : inferEventColor(title, notes);
}

function normalizeTaskPriority(priority: unknown, title = '', notes = ''): string {
  const p = String(priority ?? '').trim().toLowerCase();
  if (p === 'low' || p === 'medium' || p === 'high') {
    return p;
  }
  return inferTaskPriority(title, notes);
}

function mapEvent(row: EventRow) {
  return {
    id: row.id,
    dateId: row.date_id,
    date: row.date,
    title: row.title,
    time: row.time ?? '',
    notes: row.notes ?? '',
    color: normalizeEventColor(row.color, row.title, row.notes ?? ''),
    createdAt: row.created_at,
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  };
}

function mapTask(row: TaskRow) {
  return {
    id: row.id,
    title: row.title,
    dateId: row.date_id ?? '',
    dueDate: row.due_date ?? '',
    priority: row.priority ?? 'medium',
    notes: row.notes ?? '',
    completed: Boolean(row.completed),
    createdAt: row.created_at,
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  };
}

const calendarService = {
  async listEvents(filter: { date?: string; dateId?: string } = {}) {
    let query = 'calendar_events?select=*&order=created_at.asc';
    const rawDate = filter.date || filter.dateId;
    if (rawDate) {
      const norm = normalizeDateInput(rawDate);
      if (norm) {
        query += `&or=(date_id.eq.${encodeURIComponent(norm.dateId)},date.eq.${encodeURIComponent(norm.isoDate)})`;
      }
    }
    const rows = await pgRequest<EventRow[]>(query);
    return { events: rows.map(mapEvent) };
  },

  async scheduleEvent(input: { date?: string; dateId?: string; title?: string; time?: string; notes?: string; color?: string }) {
    const cleanTitle = typeof input.title === 'string' ? input.title.trim() : '';
    if (!cleanTitle) {
      throw Object.assign(new Error('Event title is required'), { statusCode: 400 });
    }
    const norm = normalizeDateInput(input.date || input.dateId || getDefaultTodayDateInput());
    if (!norm) {
      throw Object.assign(new Error('Valid date is required (e.g. "2026-12-15" or "dec-15")'), { statusCode: 400 });
    }
    const cleanNotes = typeof input.notes === 'string' ? input.notes.trim() : '';
    const row = {
      id: `ev_${crypto.randomUUID().slice(0, 8)}`,
      date_id: norm.dateId,
      date: norm.isoDate,
      title: cleanTitle,
      time: typeof input.time === 'string' ? input.time.trim() : '',
      notes: cleanNotes,
      color: normalizeEventColor(input.color, cleanTitle, cleanNotes),
    };
    const inserted = await pgRequest<EventRow[]>('calendar_events', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(row),
    });
    return { event: mapEvent(inserted[0]) };
  },

  async updateEvent(id: string, patch: { date?: string; dateId?: string; title?: string; time?: string; notes?: string; color?: string } = {}) {
    const existing = await pgRequest<EventRow[]>(`calendar_events?id=eq.${encodeURIComponent(id)}&select=*`);
    if (!existing.length) {
      throw Object.assign(new Error(`Event "${id}" not found`), { statusCode: 404 });
    }
    const current = existing[0];
    const updateBody: Record<string, unknown> = { updated_at: new Date().toISOString() };
    const nextTitle = (typeof patch.title === 'string' && patch.title.trim()) ? patch.title.trim() : current.title;
    const nextNotes = typeof patch.notes === 'string' ? patch.notes.trim() : (current.notes ?? '');

    if (typeof patch.title === 'string' && patch.title.trim()) {
      updateBody.title = nextTitle;
    }
    if (patch.date || patch.dateId) {
      const norm = normalizeDateInput(patch.date || patch.dateId);
      if (norm) {
        updateBody.date_id = norm.dateId;
        updateBody.date = norm.isoDate;
      }
    }
    if (typeof patch.time === 'string') updateBody.time = patch.time.trim();
    if (typeof patch.notes === 'string') updateBody.notes = nextNotes;
    if (patch.color !== undefined) {
      updateBody.color = normalizeEventColor(patch.color, nextTitle, nextNotes);
    }

    const updated = await pgRequest<EventRow[]>(`calendar_events?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(updateBody),
    });
    return { event: mapEvent(updated[0]) };
  },

  async deleteEvent(id: string) {
    const deleted = await pgRequest<EventRow[]>(`calendar_events?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    });
    if (!deleted.length) {
      throw Object.assign(new Error(`Event "${id}" not found`), { statusCode: 404 });
    }
    return { deleted: true, id, event: mapEvent(deleted[0]) };
  },

  async listTasks(filter: { completed?: unknown; date?: string; dueDate?: string; dateId?: string } = {}) {
    let query = 'calendar_tasks?select=*&order=created_at.asc';
    if (filter.completed !== undefined && filter.completed !== null && filter.completed !== '') {
      const want = filter.completed === true || filter.completed === 'true';
      query += `&completed=eq.${want}`;
    }
    const rawDate = filter.date || filter.dueDate || filter.dateId;
    if (rawDate) {
      const norm = normalizeDateInput(rawDate);
      if (norm) {
        query += `&or=(date_id.eq.${encodeURIComponent(norm.dateId)},due_date.eq.${encodeURIComponent(norm.isoDate)})`;
      }
    }
    const rows = await pgRequest<TaskRow[]>(query);
    return { tasks: rows.map(mapTask) };
  },

  async recolorEvents() {
    const rows = await pgRequest<EventRow[]>('calendar_events?select=*&order=date.asc,created_at.asc');
    const updatedEvents = [];
    for (const row of rows) {
      const targetColor = inferEventColor(row.title, row.notes ?? '');
      if (row.color !== targetColor) {
        const patched = await pgRequest<EventRow[]>(`calendar_events?id=eq.${encodeURIComponent(row.id)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ color: targetColor, updated_at: new Date().toISOString() }),
        });
        updatedEvents.push(mapEvent(patched[0]));
      }
    }
    return { updatedCount: updatedEvents.length, totalEvents: rows.length, events: updatedEvents };
  },

  async createTask(input: { title?: string; dueDate?: string; dateId?: string; priority?: string; notes?: string }) {
    const cleanTitle = typeof input.title === 'string' ? input.title.trim() : '';
    if (!cleanTitle) {
      throw Object.assign(new Error('Task title is required'), { statusCode: 400 });
    }
    const cleanNotes = typeof input.notes === 'string' ? input.notes.trim() : '';
    const norm = (input.dueDate || input.dateId) ? normalizeDateInput(input.dueDate || input.dateId) : null;
    const cleanPriority = normalizeTaskPriority(input.priority, cleanTitle, cleanNotes);

    const row = {
      id: `tsk_${crypto.randomUUID().slice(0, 8)}`,
      title: cleanTitle,
      date_id: norm ? norm.dateId : '',
      due_date: norm ? norm.isoDate : '',
      priority: cleanPriority,
      notes: cleanNotes,
      completed: false,
    };
    const inserted = await pgRequest<TaskRow[]>('calendar_tasks', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(row),
    });
    return { task: mapTask(inserted[0]) };
  },

  async updateTask(
    id: string,
    patch: { title?: string; completed?: boolean; toggle?: boolean; dueDate?: string; dateId?: string; priority?: string; notes?: string } = {},
  ) {
    const existing = await pgRequest<TaskRow[]>(`calendar_tasks?id=eq.${encodeURIComponent(id)}&select=*`);
    if (!existing.length) {
      throw Object.assign(new Error(`Task "${id}" not found`), { statusCode: 404 });
    }
    const current = existing[0];
    const updateBody: Record<string, unknown> = { updated_at: new Date().toISOString() };

    const nextTitle = (typeof patch.title === 'string' && patch.title.trim()) ? patch.title.trim() : current.title;
    const nextNotes = typeof patch.notes === 'string' ? patch.notes.trim() : (current.notes ?? '');

    if (typeof patch.title === 'string' && patch.title.trim()) {
      updateBody.title = nextTitle;
    }
    if (typeof patch.completed === 'boolean') {
      updateBody.completed = patch.completed;
    } else if (patch.toggle === true) {
      updateBody.completed = !current.completed;
    }
    if (patch.dueDate !== undefined || patch.dateId !== undefined) {
      const raw = patch.dueDate || patch.dateId;
      if (!raw) {
        updateBody.date_id = '';
        updateBody.due_date = '';
      } else {
        const norm = normalizeDateInput(raw);
        if (norm) {
          updateBody.date_id = norm.dateId;
          updateBody.due_date = norm.isoDate;
        }
      }
    }
    if (patch.priority !== undefined) {
      updateBody.priority = normalizeTaskPriority(patch.priority, nextTitle, nextNotes);
    }
    if (typeof patch.notes === 'string') updateBody.notes = nextNotes;

    const updated = await pgRequest<TaskRow[]>(`calendar_tasks?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(updateBody),
    });
    return { task: mapTask(updated[0]) };
  },

  async deleteTask(id: string) {
    const deleted = await pgRequest<TaskRow[]>(`calendar_tasks?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    });
    if (!deleted.length) {
      throw Object.assign(new Error(`Task "${id}" not found`), { statusCode: 404 });
    }
    return { deleted: true, id, task: mapTask(deleted[0]) };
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

async function executeMcpTool(name: string, args: Record<string, unknown> = {}) {
  switch (name) {
    case 'list_events':
      return await calendarService.listEvents(args as { date?: string });
    case 'schedule_event':
      return await calendarService.scheduleEvent(args as { date?: string; title?: string; time?: string; notes?: string; color?: string });
    case 'update_event':
      return await calendarService.updateEvent(String(args.id ?? ''), args as { date?: string; title?: string; time?: string; notes?: string; color?: string });
    case 'recolor_events':
      return await calendarService.recolorEvents();
    case 'delete_event':
      return await calendarService.deleteEvent(String(args.id ?? ''));
    case 'list_tasks':
      return await calendarService.listTasks(args as { completed?: unknown; dueDate?: string });
    case 'create_task':
      return await calendarService.createTask(args as { title?: string; dueDate?: string; priority?: string; notes?: string });
    case 'toggle_task':
      return await calendarService.updateTask(String(args.id ?? ''), {
        completed: typeof args.completed === 'boolean' ? args.completed : undefined,
        toggle: typeof args.completed !== 'boolean',
      });
    case 'delete_task':
      return await calendarService.deleteTask(String(args.id ?? ''));
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
  }
}

function buildOpenApiSpec() {
  const baseUrl = `${SUPABASE_URL}/functions/v1/calendar-api`;
  const spec: Record<string, unknown> = {
    openapi: '3.1.0',
    info: {
      title: 'December Calendar & Tasks API',
      version: '1.0.0',
      description: 'Control the December Calendar app from ChatGPT: view, schedule, update, and delete events and tasks.',
    },
    servers: [{ url: baseUrl }],
    paths: {
      '/api/state': {
        get: {
          operationId: 'getCalendarState',
          summary: 'Get all scheduled events and tasks',
          responses: { '200': { description: 'All events and tasks' } },
        },
      },
      '/api/events': {
        get: {
          operationId: 'listEvents',
          summary: 'List scheduled events',
          parameters: [{ name: 'date', in: 'query', required: false, schema: { type: 'string' }, description: 'Filter by date e.g. 2026-12-10 or dec-10' }],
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
                    color: { type: 'string', enum: ['auto', 'blue', 'green', 'teal', 'yellow', 'red', 'purple', 'pink'] },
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

async function handleRpcMessage(msg: Record<string, unknown>) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || !msg.method) {
    return {
      jsonrpc: '2.0',
      id: msg && msg.id !== undefined ? msg.id : null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }
  const method = String(msg.method);
  const isNotification = msg.id === undefined || msg.id === null;
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }

  const reply = (result: unknown) => (isNotification ? null : { jsonrpc: '2.0', id: msg.id, result });
  const fail = (code: number, message: string) => (isNotification ? null : { jsonrpc: '2.0', id: msg.id, error: { code, message } });

  try {
    switch (method) {
      case 'initialize': {
        const params = (msg.params ?? {}) as Record<string, unknown>;
        return reply({
          protocolVersion: params.protocolVersion || '2025-03-26',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'december-calendar-mcp', version: '1.0.0' },
          instructions: MCP_INSTRUCTIONS,
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: MCP_TOOLS });
      case 'tools/call': {
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const name = String(params.name ?? '');
        if (!name) return fail(-32602, 'Tool name is required');
        try {
          const result = await executeMcpTool(name, (params.arguments ?? {}) as Record<string, unknown>);
          return reply({
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
            isError: false,
          });
        } catch (err) {
          const e = err as { code?: number; message?: string };
          if (e.code === -32601) return fail(-32601, e.message ?? 'Unknown tool');
          return reply({
            content: [{ type: 'text', text: e.message ?? 'Tool execution failed' }],
            isError: true,
          });
        }
      }
      default:
        return fail(-32601, `Method not found: ${method}`);
    }
  } catch (err) {
    return fail(-32603, (err as Error).message || 'Internal error');
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  try {
    const url = new URL(req.url);
    const subPath = url.pathname.replace(/^\/(?:functions\/v1\/)?calendar-api/, '') || '/';

    if (subPath === '/openapi.json' && req.method === 'GET') {
      return jsonResponse(200, buildOpenApiSpec());
    }

    if ((subPath === '/api/health' || subPath === '/') && req.method === 'GET') {
      const [{ events }, { tasks }] = await Promise.all([
        calendarService.listEvents(),
        calendarService.listTasks(),
      ]);
      return jsonResponse(200, {
        ok: true,
        eventsCount: events.length,
        tasksCount: tasks.length,
        authRequired: Boolean(API_KEY),
        serverTime: new Date().toISOString(),
      });
    }

    if (!isAuthorized(req)) {
      return jsonResponse(401, { error: 'Unauthorized: provide Bearer token or X-API-Key' });
    }

    if (subPath === '/mcp') {
      if (req.method === 'GET') {
        const accept = req.headers.get('accept') ?? '';
        if (accept.includes('text/event-stream')) {
          const stream = new ReadableStream({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode(': mcp stream connected\n\n'));
              const timer = setInterval(() => {
                try {
                  controller.enqueue(enc.encode(': ping\n\n'));
                } catch {
                  clearInterval(timer);
                }
              }, 25000);
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
            },
          });
        }
        return jsonResponse(200, {
          name: 'december-calendar-mcp',
          version: '1.0.0',
          transport: 'streamable-http',
          endpoint: `${SUPABASE_URL}/functions/v1/calendar-api/mcp`,
          tools: MCP_TOOLS.map((t) => t.name),
        });
      }

      if (req.method === 'DELETE') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      if (req.method === 'POST') {
        const body = await req.json().catch(() => null);
        if (!body) return jsonResponse(400, { error: 'Invalid JSON body' });
        const messages = Array.isArray(body) ? body : [body];
        const isInit = messages.some((m) => m && m.method === 'initialize');
        const sessionId = req.headers.get('mcp-session-id') ?? (isInit ? crypto.randomUUID() : undefined);
        const extra: Record<string, string> = sessionId ? { 'Mcp-Session-Id': sessionId } : {};

        const responses = (await Promise.all(messages.map(handleRpcMessage))).filter(Boolean);
        if (responses.length === 0) {
          return new Response(null, { status: 202, headers: { ...CORS_HEADERS, ...extra } });
        }
        return jsonResponse(200, Array.isArray(body) ? responses : responses[0], extra);
      }

      return jsonResponse(405, { error: 'Method Not Allowed' });
    }

    if (subPath === '/api/state' && req.method === 'GET') {
      const [{ events }, { tasks }] = await Promise.all([
        calendarService.listEvents(),
        calendarService.listTasks(),
      ]);
      return jsonResponse(200, { events, tasks });
    }

    if (subPath === '/api/events') {
      if (req.method === 'GET') {
        return jsonResponse(200, await calendarService.listEvents({
          date: url.searchParams.get('date') ?? undefined,
          dateId: url.searchParams.get('dateId') ?? undefined,
        }));
      }
      if (req.method === 'POST') {
        const body = await req.json().catch(() => ({}));
        return jsonResponse(201, await calendarService.scheduleEvent(body));
      }
    }

    if (subPath === '/api/events/recolor' && req.method === 'POST') {
      return jsonResponse(200, await calendarService.recolorEvents());
    }

    const eventMatch = /^\/api\/events\/([^/]+)$/.exec(subPath);
    if (eventMatch) {
      const id = decodeURIComponent(eventMatch[1]);
      if (req.method === 'PATCH') {
        const body = await req.json().catch(() => ({}));
        return jsonResponse(200, await calendarService.updateEvent(id, body));
      }
      if (req.method === 'DELETE') {
        return jsonResponse(200, await calendarService.deleteEvent(id));
      }
    }

    if (subPath === '/api/tasks') {
      if (req.method === 'GET') {
        return jsonResponse(200, await calendarService.listTasks({
          completed: url.searchParams.get('completed'),
          date: url.searchParams.get('date') ?? url.searchParams.get('dueDate') ?? undefined,
        }));
      }
      if (req.method === 'POST') {
        const body = await req.json().catch(() => ({}));
        return jsonResponse(201, await calendarService.createTask(body));
      }
    }

    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(subPath);
    if (taskMatch) {
      const id = decodeURIComponent(taskMatch[1]);
      if (req.method === 'PATCH') {
        const body = await req.json().catch(() => ({}));
        return jsonResponse(200, await calendarService.updateTask(id, body));
      }
      if (req.method === 'DELETE') {
        return jsonResponse(200, await calendarService.deleteTask(id));
      }
    }

    return jsonResponse(404, { error: 'Not found' });
  } catch (err) {
    const e = err as { statusCode?: number; message?: string };
    return jsonResponse(e.statusCode || 500, { error: e.message || 'Internal Server Error' });
  }
});
