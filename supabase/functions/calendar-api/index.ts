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
  const raw = input.trim().toLowerCase();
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

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (isoMatch) {
    const [, yearStr, monthStr, dayStr] = isoMatch;
    const year = Number(yearStr);
    const month = Number(monthStr);
    const day = Number(dayStr);
    let dateId = raw;
    if (year === 2026 && month === 11 && (day === 29 || day === 30)) {
      dateId = `nov-${day}`;
    } else if (year === 2026 && month === 12 && day >= 1 && day <= 31) {
      dateId = `dec-${day}`;
    } else if (year === 2027 && month === 1 && (day === 1 || day === 2)) {
      dateId = `jan-${day}`;
    }
    return { dateId, isoDate: raw };
  }

  const monthDayMatch = /^(nov|november|dec|december|jan|january)?\s*[-/]?\s*(\d{1,2})$/.exec(raw);
  if (monthDayMatch) {
    const monWord = monthDayMatch[1] || 'dec';
    const day = Number(monthDayMatch[2]);
    const mon = monWord.startsWith('nov') ? 'nov' : monWord.startsWith('jan') ? 'jan' : 'dec';
    const candidateId = `${mon}-${day}`;
    if (VALID_GRID_IDS.has(candidateId)) {
      return normalizeDateInput(candidateId);
    }
    if (day >= 1 && day <= 31) {
      const year = mon === 'jan' ? 2027 : 2026;
      const monthNum = mon === 'nov' ? '11' : mon === 'jan' ? '01' : '12';
      return {
        dateId: candidateId,
        isoDate: `${year}-${monthNum}-${String(day).padStart(2, '0')}`,
      };
    }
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
  status?: string;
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
  status?: string;
  created_at: string;
  updated_at?: string | null;
}

const LEGACY_TO_CATEGORY: Record<string, string> = {
  blue: 'work',
  green: 'personal',
  yellow: 'important',
  red: 'urgent',
  purple: 'other',
  work: 'work',
  personal: 'personal',
  important: 'important',
  urgent: 'urgent',
  other: 'other',
};

const CATEGORY_TO_LEGACY: Record<string, string> = {
  work: 'blue',
  personal: 'green',
  important: 'yellow',
  urgent: 'red',
  other: 'purple',
};

function inferEventCategory(title: string, notes = ''): string {
  const text = `${title} ${notes}`.toLowerCase();
  if (/\b(urgent|asap|deadline|due|exam|midterm|final|quiz|doctor|dentist|hospital|clinic|medical|checkup|therapy|emergency|bill|bills|rent|tax|payment|invoice|submit|submission)\b/.test(text)) {
    return 'urgent';
  }
  if (/\b(important|interview|presentation|demo|pitch|study|class|lecture|course|workshop|seminar|homework|assignment|tutorial|read|reading|book|learn|practice|revision|plan|planning|journal)\b/.test(text)) {
    return 'important';
  }
  if (/\b(travel|trip|flight|train|bus|metro|cab|uber|ola|drive|commute|airport|station|hotel|vacation|gym|workout|exercise|run|running|jog|yoga|swim|cycling|walk|hike|sport|match|errand|groceries|grocery|shopping|market|lunch|breakfast|brunch|coffee|dinner|family)\b/.test(text)) {
    return 'personal';
  }
  if (/\b(movie|movies|cinema|film|imax|theatrical|avengers|dune|show|series|episode|watch|netflix|concert|gig|music|festival|game|gaming|party|date|birthday|wedding|anniversary|hangout|outing|club|theater|theatre)\b/.test(text)) {
    return 'other';
  }
  return 'work';
}

function normalizeEventCategory(categoryOrColor: unknown, title = '', notes = ''): string {
  const raw = String(categoryOrColor ?? '').trim().toLowerCase();
  if (!raw || raw === 'auto') {
    return inferEventCategory(title, notes);
  }
  return LEGACY_TO_CATEGORY[raw] ?? inferEventCategory(title, notes);
}

function normalizeEventStatus(status: unknown): 'active' | 'cancelled' {
  return String(status ?? '').trim().toLowerCase() === 'cancelled' ? 'cancelled' : 'active';
}

function normalizeTaskStatus(status: unknown, completed: boolean): 'pending' | 'completed' | 'cancelled' {
  const s = String(status ?? '').trim().toLowerCase();
  if (s === 'cancelled') return 'cancelled';
  if (s === 'completed' || completed) return 'completed';
  return 'pending';
}

function mapEvent(row: EventRow) {
  const category = normalizeEventCategory(row.color, row.title, row.notes ?? '');
  return {
    id: row.id,
    dateId: row.date_id,
    date: row.date,
    title: row.title,
    time: row.time ?? '',
    notes: row.notes ?? '',
    category,
    color: CATEGORY_TO_LEGACY[category] ?? 'blue',
    status: normalizeEventStatus(row.status),
    createdAt: row.created_at,
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  };
}

function mapTask(row: TaskRow) {
  const status = normalizeTaskStatus(row.status, Boolean(row.completed));
  return {
    id: row.id,
    title: row.title,
    dateId: row.date_id ?? '',
    dueDate: row.due_date ?? '',
    priority: row.priority ?? 'medium',
    notes: row.notes ?? '',
    completed: status === 'completed',
    status,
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

  async scheduleEvent(input: { date?: string; dateId?: string; title?: string; time?: string; notes?: string; color?: string; category?: string; status?: string }) {
    const cleanTitle = typeof input.title === 'string' ? input.title.trim() : '';
    if (!cleanTitle) {
      throw Object.assign(new Error('Event title is required'), { statusCode: 400 });
    }
    const norm = normalizeDateInput(input.date || input.dateId || 'dec-10');
    if (!norm) {
      throw Object.assign(new Error('Valid date is required (e.g. "2026-12-15" or "dec-15")'), { statusCode: 400 });
    }
    const cleanNotes = typeof input.notes === 'string' ? input.notes.trim() : '';
    const resolvedCategory = normalizeEventCategory(input.category ?? input.color, cleanTitle, cleanNotes);
    const row = {
      id: `ev_${crypto.randomUUID().slice(0, 8)}`,
      date_id: norm.dateId,
      date: norm.isoDate,
      title: cleanTitle,
      time: typeof input.time === 'string' ? input.time.trim() : '',
      notes: cleanNotes,
      color: CATEGORY_TO_LEGACY[resolvedCategory] ?? 'blue',
      status: normalizeEventStatus(input.status),
    };
    const inserted = await pgRequest<EventRow[]>('calendar_events', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(row),
    });
    return { event: mapEvent(inserted[0]) };
  },

  async updateEvent(id: string, patch: { date?: string; dateId?: string; title?: string; time?: string; notes?: string; color?: string; category?: string; status?: string } = {}) {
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
    if (patch.category !== undefined || patch.color !== undefined) {
      const resolvedCategory = normalizeEventCategory(patch.category ?? patch.color, nextTitle, nextNotes);
      updateBody.color = CATEGORY_TO_LEGACY[resolvedCategory] ?? 'blue';
    }
    if (patch.status !== undefined) {
      updateBody.status = normalizeEventStatus(patch.status);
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

  async createTask(input: { title?: string; dueDate?: string; dateId?: string; priority?: string; notes?: string; status?: string }) {
    const cleanTitle = typeof input.title === 'string' ? input.title.trim() : '';
    if (!cleanTitle) {
      throw Object.assign(new Error('Task title is required'), { statusCode: 400 });
    }
    const norm = (input.dueDate || input.dateId) ? normalizeDateInput(input.dueDate || input.dateId) : null;
    const allowed = new Set(['low', 'medium', 'high']);
    const cleanPriority = allowed.has(String(input.priority ?? '').toLowerCase())
      ? String(input.priority).toLowerCase()
      : 'medium';
    const cleanStatus = normalizeTaskStatus(input.status, false);

    const row = {
      id: `tsk_${crypto.randomUUID().slice(0, 8)}`,
      title: cleanTitle,
      date_id: norm ? norm.dateId : '',
      due_date: norm ? norm.isoDate : '',
      priority: cleanPriority,
      notes: typeof input.notes === 'string' ? input.notes.trim() : '',
      completed: cleanStatus === 'completed',
      status: cleanStatus,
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
    patch: { title?: string; completed?: boolean; toggle?: boolean; dueDate?: string; dateId?: string; priority?: string; notes?: string; status?: string } = {},
  ) {
    const existing = await pgRequest<TaskRow[]>(`calendar_tasks?id=eq.${encodeURIComponent(id)}&select=*`);
    if (!existing.length) {
      throw Object.assign(new Error(`Task "${id}" not found`), { statusCode: 404 });
    }
    const current = existing[0];
    const updateBody: Record<string, unknown> = { updated_at: new Date().toISOString() };

    if (typeof patch.title === 'string' && patch.title.trim()) {
      updateBody.title = patch.title.trim();
    }
    if (patch.status !== undefined) {
      const cleanStatus = normalizeTaskStatus(patch.status, false);
      updateBody.status = cleanStatus;
      updateBody.completed = cleanStatus === 'completed';
    } else if (typeof patch.completed === 'boolean') {
      updateBody.completed = patch.completed;
      updateBody.status = patch.completed ? 'completed' : 'pending';
    } else if (patch.toggle === true) {
      const nextCompleted = !current.completed;
      updateBody.completed = nextCompleted;
      updateBody.status = nextCompleted ? 'completed' : 'pending';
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
    if (typeof patch.priority === 'string' && ['low', 'medium', 'high'].includes(patch.priority.toLowerCase())) {
      updateBody.priority = patch.priority.toLowerCase();
    }
    if (typeof patch.notes === 'string') updateBody.notes = patch.notes.trim();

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

const MCP_TOOLS = [
  {
    name: 'list_events',
    description: 'List scheduled calendar events. Optionally filter by date (e.g. "2026-12-10" or "dec-10").',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Optional date filter like "2026-12-15" or "dec-15".' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'schedule_event',
    description: 'Schedule a new event on the December calendar.',
    inputSchema: {
      type: 'object',
      required: ['date', 'title'],
      properties: {
        date: { type: 'string', description: 'Date to schedule on, e.g. "2026-12-15", "dec-15", or "15".' },
        title: { type: 'string', description: 'Event title shown on the calendar.' },
        time: { type: 'string', description: 'Optional time string, e.g. "7:30 PM" or "7:30 PM - 8:30 PM".' },
        category: { type: 'string', enum: ['auto', 'work', 'personal', 'important', 'urgent', 'other'], description: 'Event category (defaults to auto based on title/notes).' },
        color: { type: 'string', enum: ['auto', 'blue', 'green', 'yellow', 'red', 'purple'], description: 'Legacy color alias for category.' },
        status: { type: 'string', enum: ['active', 'cancelled'], description: 'Schedule status.' },
        notes: { type: 'string', description: 'Optional notes.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'update_event',
    description: 'Update an existing scheduled calendar event by its ID.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Event ID (from list_events).' },
        date: { type: 'string', description: 'New date.' },
        title: { type: 'string', description: 'New title.' },
        time: { type: 'string', description: 'New time.' },
        category: { type: 'string', enum: ['auto', 'work', 'personal', 'important', 'urgent', 'other'], description: 'New category.' },
        color: { type: 'string', enum: ['auto', 'blue', 'green', 'yellow', 'red', 'purple'], description: 'Legacy color alias.' },
        status: { type: 'string', enum: ['active', 'cancelled'], description: 'Set to cancelled or active.' },
        notes: { type: 'string', description: 'New notes.' },
      },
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
    description: 'Create a new task in the calendar Tasks list.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string', description: 'Task title.' },
        dueDate: { type: 'string', description: 'Optional due date, e.g. "2026-12-12" or "dec-12".' },
        priority: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Task priority.' },
        status: { type: 'string', enum: ['pending', 'completed', 'cancelled'], description: 'Task status (defaults to pending).' },
        notes: { type: 'string', description: 'Optional task notes.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'toggle_task',
    description: 'Mark a task completed, pending, or cancelled (or toggle completion).',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Task ID (from list_tasks).' },
        completed: { type: 'boolean', description: 'Explicit completion status; omit to toggle.' },
        status: { type: 'string', enum: ['pending', 'completed', 'cancelled'], description: 'Optional explicit task status.' },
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
      return await calendarService.scheduleEvent(args as { date?: string; title?: string; time?: string; notes?: string; color?: string; category?: string; status?: string });
    case 'update_event':
      return await calendarService.updateEvent(String(args.id ?? ''), args as { date?: string; title?: string; time?: string; notes?: string; color?: string; category?: string; status?: string });
    case 'delete_event':
      return await calendarService.deleteEvent(String(args.id ?? ''));
    case 'list_tasks':
      return await calendarService.listTasks(args as { completed?: unknown; dueDate?: string });
    case 'create_task':
      return await calendarService.createTask(args as { title?: string; dueDate?: string; priority?: string; notes?: string; status?: string });
    case 'toggle_task':
      return await calendarService.updateTask(String(args.id ?? ''), {
        completed: typeof args.completed === 'boolean' ? args.completed : undefined,
        status: typeof args.status === 'string' ? args.status : undefined,
        toggle: typeof args.completed !== 'boolean' && typeof args.status !== 'string',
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
                    category: { type: 'string', enum: ['auto', 'work', 'personal', 'important', 'urgent', 'other'], description: 'Event category' },
                    color: { type: 'string', enum: ['auto', 'blue', 'green', 'yellow', 'red', 'purple'], description: 'Optional legacy badge color' },
                    status: { type: 'string', enum: ['active', 'cancelled'] },
                    notes: { type: 'string', description: 'Optional notes' },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Created event' } },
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
                    category: { type: 'string', enum: ['auto', 'work', 'personal', 'important', 'urgent', 'other'] },
                    color: { type: 'string', enum: ['auto', 'blue', 'green', 'yellow', 'red', 'purple'] },
                    status: { type: 'string', enum: ['active', 'cancelled'] },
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
                    priority: { type: 'string', enum: ['low', 'medium', 'high'] },
                    status: { type: 'string', enum: ['pending', 'completed', 'cancelled'] },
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
                    status: { type: 'string', enum: ['pending', 'completed', 'cancelled'] },
                    dueDate: { type: 'string' },
                    priority: { type: 'string', enum: ['low', 'medium', 'high'] },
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
