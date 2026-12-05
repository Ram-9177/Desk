// Outbound email through a Power Automate HTTP-triggered flow, configured from the Email page.
import { all, run } from '../db.ts';
import { guardedFetch } from './netguard.ts';

// Settings are read on every email, so they live in memory: loaded once at start, updated on every save (one app process).
let settings: Obj = {};
export const loadSettings = async () => {
  settings = Object.fromEntries((await all('SELECT key, value FROM app_settings')).map(r => [r.key, r.value]));
};
export const getSettings = () => settings;
export async function setSetting(k, v) {
  await run('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value', k, v);
  settings = { ...settings, [k]: v };
}

// ---------- templates ----------
// Fill-in fields an admin can use in subjects and messages. {{name}} is replaced with the value.
export const VARS = {
  requestor_name: 'Requestor’s name',
  ticket_no: 'Ticket number, e.g. 0042',
  subject: 'Ticket subject',
  description: 'What the requestor wrote',
  service: 'Service (team) name',
  location: 'Location / room',
  campus: 'Campus name',
  status: 'Status in words',
  priority: 'Priority (staff emails only; requestors never see it)',
  due: 'Target close time',
  providers: 'Provider names',
  ticket_link: 'Requestor’s ticket page link',
  staff_link: 'Staff link to the ticket',
  portal_link: 'Campus portal link',
  note: 'Note / reason typed at this step',
  actor_name: 'Person who made the change',
  hold_reason: 'Hold reason',
  resume_by: 'Expected resume time',
  reopen_days: 'Days allowed to reopen',
  from_service: 'Previous service',
  to_service: 'New service',
  staff_name: 'Staff member’s name',
  staff_email: 'Staff sign-in email',
  escalated_to_name: 'Person the ticket was escalated to',
  temp_password: 'Temporary password',
  password: 'The new password they chose',
  role_name: 'Staff member’s role',
  services: 'Services they handle',
  how_it_works: 'What this person does in ONE Desk, by their role (service provider, campus admin, super admin)',
  login_link: 'ONE Desk sign-in link',
  count: 'Number of tickets',
  ticket_list: 'List of tickets',
  progress: 'Block: progress tracker and what happens next',
  ticket_details: 'Block: all ticket details and form answers',
  timeline: 'Block: latest updates and notes',
  guide: 'Block: link to the step-by-step guide (a requestor’s first ticket; the provider guide in the welcome email)',
  affected_note: 'When the report joined a ticket others raised the same day: how many others reported it',
  queue_note: 'When the team’s tickets for today are full: the queue number, how many are ahead and the day it reaches the team',
  queue_no: 'Queue number (empty once the ticket reaches the team)',
  lands_on: 'Day and time a queued ticket reaches the team',
};
// What a requestor's email leaves out: the priority (the service provider sets it, for the team only).
export const forRequestor = v => ({
  ...v,
  priority: '',
  ...(Array.isArray(v.ticket_details) ? { ticket_details: v.ticket_details.filter(([k]) => k !== 'Priority') } : {}),
});
// Block fields: put one alone on its own line and it becomes a designed section of the email.
export const BLOCKS = ['progress', 'ticket_details', 'timeline', 'guide'];
const T = [
  'requestor_name',
  'ticket_no',
  'subject',
  'description',
  'service',
  'location',
  'campus',
  'status',
  'priority',
  'due',
  'providers',
  'ticket_link',
  'staff_link',
  'portal_link',
  'queue_no',
  'lands_on',
  'queue_note',
  ...BLOCKS,
];
const STAFF = ['staff_name', 'staff_email', 'temp_password', 'login_link', 'campus', 'role_name', 'services'];
const STAFF_PW = ['staff_name', 'staff_email', 'password', 'login_link', 'campus', 'role_name', 'services'];

// The provider guide (a shared claude.ai page), linked from every new staff account's welcome email
export const PROVIDER_GUIDE = process.env.PROVIDER_GUIDE_URL || 'https://claude.ai/artifact/XwZ2wYi78wQ7t8PcCMpHhv';

// Every step that sends mail, with its default template.
export const MAIL_EVENTS = [
  {
    key: 'created',
    label: 'Ticket received',
    who: 'Requestor',
    when: 'A ticket is raised (portal, walk-in or phone)',
    vars: [...T, 'guide', 'affected_note'],
    subject: '[{{ticket_no}}] Ticket received: {{subject}}',
    body: "Hi {{requestor_name}},\nThank you, we have received your request for the {{service}} team. You don't need to do anything else.\n**{{affected_note}}**\n**{{queue_note}}**\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\n{{ticket_details}}\n{{guide}}",
  },
  {
    key: 'queue_landed',
    label: 'Ticket reached the team (from the queue)',
    who: 'Requestor',
    when: 'A ticket that waited in the team’s daily queue reaches the team',
    vars: T,
    subject: '[{{ticket_no}}] Your ticket has reached the {{service}} team',
    body: 'Hi {{requestor_name}},\nYour wait in the queue is over: "{{subject}}" is now with the **{{service}}** team, who will pick it up shortly.\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'new_ticket',
    label: 'New ticket in the queue',
    who: 'Service providers',
    when: 'A ticket arrives in their service',
    vars: T,
    subject: '[{{ticket_no}}] New ticket: {{subject}}',
    body: 'A new ticket has arrived in **{{service}}**. Target: {{due}}.\n[[Open the ticket|{{staff_link}}]]\n{{ticket_details}}',
  },
  {
    key: 'status_in_progress',
    label: 'Work started',
    who: 'Requestor',
    when: 'A provider starts working on it',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] Work has started on your ticket',
    body: 'Hi {{requestor_name}},\nThank you for reporting "{{subject}}". We have started working on it.\n> {{note}}\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\nThank you,\n**{{actor_name}}** · {{service}} team\nONE DESK, {{campus}}\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'status_hold',
    label: 'Ticket on hold',
    who: 'Requestor',
    when: 'A provider puts it on hold',
    vars: [...T, 'note', 'actor_name', 'hold_reason', 'resume_by'],
    subject: '[{{ticket_no}}] Your ticket is on hold',
    body: 'Hi {{requestor_name}},\nThank you for your patience. Your ticket "{{subject}}" is on hold for a short while ({{hold_reason}}); we will resume by {{resume_by}}.\n> {{note}}\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\nThank you,\n**{{actor_name}}** · {{service}} team\nONE DESK, {{campus}}\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'status_open',
    label: 'Work resumed',
    who: 'Requestor',
    when: 'A hold ends',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] Work has resumed on your ticket',
    body: 'Hi {{requestor_name}},\nGood news: work on "{{subject}}" has resumed.\n> {{note}}\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\nThank you,\n**{{actor_name}}** · {{service}} team\nONE DESK, {{campus}}\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'status_closed',
    label: 'Ticket closed',
    who: 'Requestor',
    when: 'A provider closes it',
    vars: [...T, 'note', 'actor_name', 'reopen_days'],
    subject: '[{{ticket_no}}] Your ticket is closed',
    body: 'Hi {{requestor_name}},\nThank you for reporting "{{subject}}". It is now resolved.\n> {{note}}\n{{progress}}\n[[View or reopen your ticket|{{ticket_link}}]]\nThank you,\n**{{actor_name}}** · {{service}} team\nONE DESK, {{campus}}\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'suggestion_closed',
    label: 'Suggestion closed',
    who: 'Requestor',
    when: 'A provider closes a suggestion',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] Thank you for your suggestion',
    body: 'Hi {{requestor_name}},\nThank you for your suggestion "{{subject}}". The {{service}} team has gone through it.\n> {{note}}\n[[View your suggestion|{{ticket_link}}]]\nThank you,\n**{{actor_name}}** · {{service}} team\nONE DESK, {{campus}}\n{{timeline}}',
  },
  {
    key: 'joined_into',
    label: 'Handled with others',
    who: 'Requestor',
    when: 'A provider joins their ticket into another for the same problem',
    vars: [...T, 'actor_name'],
    subject: '[{{ticket_no}}] Your ticket is being handled with others',
    body: 'Hi {{requestor_name}},\nYour ticket {{ticket_no}} reports the same problem as other reports in {{location}}, so the {{service}} team is fixing them as one job. Your number stays **{{ticket_no}}** and you will get every update.\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\nThank you,\n**{{actor_name}}** · {{service}} team\nONE DESK, {{campus}}\n{{ticket_details}}',
  },
  {
    key: 'split_out',
    label: 'Handled separately',
    who: 'Requestor',
    when: 'A provider separates their report from a shared ticket',
    vars: [...T, 'actor_name', 'note'],
    subject: '[{{ticket_no}}] Your ticket is now handled separately',
    body: 'Hi {{requestor_name}},\nThe {{service}} team looked at your report and it is a different problem from the one it was grouped with, so it now has its own ticket **{{ticket_no}}** with a fresh target of {{due}}.\n> {{note}}\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\nThank you,\n**{{actor_name}}** · {{service}} team\nONE DESK, {{campus}}\n{{ticket_details}}',
  },
  {
    key: 'status_rejected',
    label: 'Ticket rejected',
    who: 'Requestor',
    when: 'A provider rejects it',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] Your ticket could not be accepted',
    body: 'Hi {{requestor_name}},\nThank you for reaching out about "{{subject}}". We are sorry, but we could not take this one up.\n> {{note}}\nYou can raise a new ticket at any time.\n{{progress}}\n[[Raise a new ticket|{{portal_link}}]]\nThank you,\n**{{actor_name}}** · {{service}} team\nONE DESK, {{campus}}\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'note',
    label: 'Update from the provider',
    who: 'Requestor',
    when: 'A provider adds a public note',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] New update on your ticket',
    body: 'Hi {{requestor_name}},\nHere is an update on "{{subject}}".\n> {{note}}\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\nThank you,\n**{{actor_name}}** · {{service}} team\nONE DESK, {{campus}}\n{{timeline}}',
  },
  {
    key: 'reopen_requested',
    label: 'Reopen requested',
    who: 'Provider who closed it',
    when: 'The requestor asks to reopen a closed ticket (they accept or decline)',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] Reopen requested: {{subject}}',
    body: '{{actor_name}} asks to reopen "{{subject}}", which you closed.\nReason: {{note}}\nOpen the ticket to accept (it reopens with a fresh target) or decline (it stays closed). You can reply with a note first.\n[[Accept or decline|{{staff_link}}]]\n{{timeline}}',
  },
  {
    key: 'reopen_accepted',
    label: 'Reopen accepted',
    who: 'Requestor',
    when: 'The provider accepts their reopen request',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] Your ticket is reopened',
    body: 'Hi {{requestor_name}},\n{{actor_name}} accepted your request: "{{subject}}" is open again and the team is on it.\n> {{note}}\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\n{{timeline}}',
  },
  {
    key: 'reopen_declined',
    label: 'Reopen declined',
    who: 'Requestor',
    when: 'The provider declines their reopen request',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] About your reopen request',
    body: 'Hi {{requestor_name}},\n{{actor_name}} looked at your request to reopen "{{subject}}" and kept it closed:\n> {{note}}\nStill a problem? Reply with a note on the ticket, or raise a new ticket.\n[[View your ticket|{{ticket_link}}]]\n{{timeline}}',
  },
  {
    key: 'reminder',
    label: 'Reminder',
    who: 'Provider who set it',
    when: 'A reminder a provider set on a ticket comes due (the ticket itself does not change)',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] Reminder: {{subject}}', // the note is private to the person who set it: it stays out of the subject (subjects show in the Email log)
    body: 'Hi {{actor_name}},\nYou asked to be reminded about "{{subject}}":\n> {{note}}\nStatus: {{status}}\n[[Open the ticket|{{staff_link}}]]\n{{ticket_details}}',
  },
  {
    key: 'requestor_note',
    label: 'Requestor added a note',
    who: 'Service providers',
    when: 'The requestor adds a note on the ticket page',
    vars: [...T, 'note'],
    subject: '[{{ticket_no}}] {{requestor_name}} added a note',
    body: '{{requestor_name}} added a note to "{{subject}}":\n{{note}}\n[[Open the ticket|{{staff_link}}]]\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'transferred',
    label: 'Ticket transferred',
    who: 'Old and new service providers',
    when: 'A ticket moves to another service',
    vars: [...T, 'note', 'actor_name', 'from_service', 'to_service'],
    subject: '[{{ticket_no}}] Ticket moved to {{to_service}}',
    body: '"{{subject}}" was moved from {{from_service}} to **{{to_service}}** by {{actor_name}}.\nReason: {{note}}\nNew target: {{due}}\n[[Open the ticket|{{staff_link}}]]\n{{ticket_details}}\n{{timeline}}',
  },
  {
    key: 'transferred_requestor',
    label: 'Ticket moved to another team',
    who: 'Requestor',
    when: 'A ticket moves to another service',
    vars: [...T, 'note', 'actor_name', 'from_service', 'to_service'],
    subject: '[{{ticket_no}}] Your ticket moved to {{to_service}}',
    body: 'Hi {{requestor_name}},\nYour ticket "{{subject}}" is now with the **{{to_service}}** team, who can help you best.\n> {{note}}\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'reopened',
    label: 'Ticket reopened',
    who: 'Service providers',
    when: 'The requestor (or staff) reopens a closed ticket',
    vars: [...T, 'note', 'actor_name'],
    subject: '[{{ticket_no}}] Ticket reopened: {{subject}}',
    body: '"{{subject}}" was reopened by {{actor_name}}.\nReason: {{note}}\nNew target: {{due}}\n[[Open the ticket|{{staff_link}}]]\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'escalated',
    label: 'Ticket escalated',
    who: 'Escalation officers',
    when: 'A ticket misses its target by the campus’s escalate-after days',
    vars: [...T, 'note', 'escalated_to_name'],
    subject: '[{{ticket_no}}] Escalated to {{escalated_to_name}}: {{subject}}',
    body: 'This ticket has been escalated to **{{escalated_to_name}}**.\n{{note}}\nPlease take it forward and update the requestor.\n[[Open the ticket|{{staff_link}}]]\n{{ticket_details}}\n{{timeline}}',
  },
  {
    key: 'escalated_requestor',
    label: 'Escalation acknowledgement',
    who: 'Requestor',
    when: 'Their ticket is escalated',
    vars: [...T, 'escalated_to_name'],
    subject: '[{{ticket_no}}] We have escalated your ticket',
    body: 'Hi {{requestor_name}},\nYour ticket "{{subject}}" is taking longer than we planned, so it has been escalated to **{{escalated_to_name}}** for faster help. We are sorry for the wait.\n{{progress}}\n[[View your ticket|{{ticket_link}}]]\n{{timeline}}\n{{ticket_details}}',
  },
  {
    key: 'invite',
    label: 'New staff account',
    who: 'New staff member',
    when: 'An admin adds a person',
    vars: [...STAFF, 'guide', 'how_it_works'],
    subject: '[ONE Desk] Welcome to ONE Desk, your sign-in details',
    body:
      'Hi {{staff_name}},\nWelcome to **ONE Desk**, the service desk of {{campus}}. Students and staff raise their requests here, and you help solve them.\n' +
      'Your role: {{role_name}}\nYour services: {{services}}\n**How it works**\n{{how_it_works}}\n{{guide}}\n' +
      '**Your sign-in details**\nEmail: {{staff_email}}\nTemporary password: {{temp_password}}\n[[Sign in to ONE Desk|{{login_link}}]]\n' +
      'You will be asked to choose your own password the first time you sign in. The temporary password works for 14 days. Please keep these details private.',
  },
  {
    key: 'password_changed',
    label: 'Password changed',
    who: 'Staff member',
    when: 'They set their own password (first sign-in or Profile)',
    vars: STAFF_PW,
    subject: '[ONE Desk] Your password was changed',
    body:
      'Hi {{staff_name}},\nYour ONE Desk password was changed just now. Here are your sign-in details for your records.\nEmail: {{staff_email}}\nPassword: {{password}}\n[[Sign in to ONE Desk|{{login_link}}]]\n' +
      'If you did not make this change, tell your admin straight away so they can reset it. Keep this email private, or delete it once your password is saved somewhere safe.',
  },
  {
    key: 'email_changed',
    label: 'Sign-in email changed',
    who: 'Staff member (their old address)',
    when: 'The email they sign in with is changed',
    vars: ['staff_name', 'new_email', 'changed_by', 'login_link', 'campus'],
    subject: '[ONE Desk] Your sign-in email was changed',
    body:
      'Hi {{staff_name}},\nThe email you use to sign in to ONE Desk was changed by {{changed_by}}. From now on you sign in with: {{new_email}}\n' +
      'This address no longer receives ONE Desk sign-in or password emails.\nIf you did not expect this change, tell your admin straight away.\n[[Sign in to ONE Desk|{{login_link}}]]',
  },
  {
    key: 'password_forgot',
    label: 'Forgot password',
    who: 'Staff member',
    when: 'They tap Forgot password? on the sign-in page',
    vars: STAFF,
    subject: '[ONE Desk] Your temporary password',
    body: 'Hi {{staff_name}},\nSomeone (hopefully you) asked for a new ONE Desk password.\nEmail: {{staff_email}}\nTemporary password: {{temp_password}}\nIt works for 1 hour. Sign in with it and you will be asked to choose a new password.\nDidn’t ask for this? Ignore this email: your current password still works.\n[[Sign in to ONE Desk|{{login_link}}]]',
  },
  {
    key: 'password_reset',
    label: 'Password reset',
    who: 'Staff member',
    when: 'An admin resets their password',
    vars: STAFF,
    subject: '[ONE Desk] Your password was reset',
    body: 'Hi {{staff_name}},\nAn admin reset your ONE Desk password.\nEmail: {{staff_email}}\nTemporary password: {{temp_password}}\nIt works for 14 days. You will be asked to choose a new password when you sign in.\n[[Sign in to ONE Desk|{{login_link}}]]',
  },
  {
    key: 'digest',
    label: 'Morning brief: my team (08:30)',
    who: 'Service providers',
    when: 'Each working morning at 08:30 campus time, when their team has open tickets',
    vars: ['staff_name', 'campus', 'team', 'date', 'count', 'open_text', 'counts', 'ticket_list', 'login_link'],
    subject: '[Morning brief] {{team}}: {{open_text}} · {{date}}',
    body: 'Good morning {{staff_name}},\nHere is where **{{team}}** stands this morning.\n{{counts}}\n{{ticket_list}}\n[[Open ONE Desk|{{login_link}}]]',
  },
  {
    key: 'digest_admin',
    label: 'Morning brief: whole campus (08:30)',
    who: 'Campus admins',
    when: 'Each working morning at 08:30 campus time',
    vars: ['staff_name', 'campus', 'date', 'count', 'open_text', 'counts', 'ticket_list', 'login_link'],
    subject: '[Morning brief] {{campus}}: {{open_text}} · {{date}}',
    body: 'Good morning {{staff_name}},\nHere is the whole campus this morning.\n{{counts}}\n{{ticket_list}}\n[[Open ONE Desk|{{login_link}}]]',
  },
];
export const eventByKey = k => MAIL_EVENTS.find(e => e.key === k);
// "How it works" in the welcome email, by role: each person reads what is true for them.
export const HOW_IT_WORKS = {
  provider:
    '• You get an email when a new ticket arrives in your services. It also shows on your ONE Desk home screen.\n' +
    '• Open the ticket, choose the status (In progress, On hold, Closed) and add a short note. The requestor is emailed every update.\n' +
    '• Every ticket has a target time, counted in working hours only. Closing on time earns you points; tickets that miss it are escalated.',
  tenant_admin:
    '• You see every ticket of your campus. The Attention page shows what needs you: overdue and escalated tickets, teams with nobody on them, emails that failed.\n' +
    '• You add people and teams, and set the target times, working days and hours.\n' +
    '• Each working morning at 08:30 you get a brief of the whole campus by email.',
  super_admin:
    '• You see every campus: switch between them at the top of the screen.\n' +
    '• You add campuses, campus admins and teams, and set up the Email page (the mail connection and the wording of every email).\n' +
    '• On a campus with no campus admin, a ticket that misses its target is escalated to you.',
};

// Sample values for previews on the Email page.
export const SAMPLE = {
  requestor_name: 'Meena',
  ticket_no: '0042',
  subject: 'Fan not working',
  description: 'Ceiling fan stopped working this morning.',
  service: 'Electrical',
  location: 'Hostel H2, room 214',
  campus: "St. Mary's Rehabilitation University",
  status: 'Open',
  priority: 'Medium',
  due: '29 Oct 2026, 3:15 pm',
  providers: 'Suresh Babu',
  escalated_to_name: 'Priya Reddy',
  note: 'The electrician will replace the fan motor.',
  actor_name: 'Suresh Babu',
  hold_reason: 'Waiting for parts / material',
  resume_by: '30 Oct 2026, 3:15 pm',
  reopen_days: 7,
  from_service: 'Electrical',
  to_service: 'IT Support',
  team: 'Electrical',
  date: 'Wed, 28 Oct',
  open_text: '2 open tickets',
  counts: '2 open · Overdue 1 · Due today 0 · In progress 0 · On hold 1\nYesterday: 3 raised, 2 closed',
  how_it_works: HOW_IT_WORKS.provider,
  staff_name: 'Kiran Kumar',
  staff_email: 'kiran@yourcampus.edu',
  temp_password: 'Sample-Pass-42',
  password: 'MyNewPass2026',
  role_name: 'Service provider',
  services: 'Electrical, IT Support',
  count: 2,
  ticket_list:
    '\nOVERDUE (1)\n#0039 · Projector not working · Block A, room 12 · was due 27 Oct 2026, 5:00 pm\n\nON HOLD (1)\n#0042 · Fan not working · Hostel H2, room 214 · resume by 30 Oct 2026, 3:15 pm',
  progress: {
    status: 'open',
    service: 'Electrical',
    due: '29 Oct 2026, 3:15 pm',
    hold_reason: 'Waiting for parts / material',
    resume_by: '30 Oct 2026, 3:15 pm',
    reopen_days: 7,
    closed_at: '28 Oct 2026, 5:40 pm',
  },
  ticket_details: [
    ['Ticket', '0042'],
    ['Service', 'Electrical'],
    ['Subject', 'Fan not working'],
    ['Description', 'Ceiling fan stopped working this morning.'],
    ['Location', 'Hostel H2, room 214'],
    ['Issue', 'Fan'],
    ['Priority', 'Medium'],
    ['Raised on', '28 Oct 2026, 9:05 am'],
    ['Target', '29 Oct 2026, 3:15 pm'],
    ['Handled by', 'Suresh Babu'],
  ],
  timeline: {
    more: false,
    reader: 'sample',
    items: [
      {
        at: '28 Oct, 11:20 am',
        title: 'Work started',
        tone: '#7A5AF8',
        by: { name: 'Suresh Babu', team: 'Electrical' },
        body: 'The electrician will replace the fan motor.',
      },
      { at: '28 Oct, 9:20 am', title: 'Reached the Electrical team', tone: '#2E90FA', by: null, body: '' },
      { at: '28 Oct, 9:05 am', title: 'Ticket received', tone: '#17B26A', by: { id: 'sample', name: 'Meena', requestor: true }, body: '' },
    ],
  },
};
// Preview the progress block in the state that matches the email.
const SAMPLE_STATE = {
  created: 'open',
  new_ticket: 'open',
  queue_landed: 'open',
  reopen_requested: 'closed',
  reopen_declined: 'closed',
  reopen_accepted: 'open',
  status_hold: 'hold',
  status_closed: 'closed',
  suggestion_closed: 'closed',
  status_rejected: 'rejected',
  joined_into: 'in_progress',
  split_out: 'open',
};
const sampleAll = (base, key) => ({
  ...SAMPLE,
  ticket_details: [...SAMPLE.ticket_details, ['Photos', [{ url: `${base}/logo-mark.png`, name: 'photo.jpg' }]]],
  guide: key === 'invite' ? { kind: 'provider', url: PROVIDER_GUIDE } : { kind: 'requestor', url: `${base}/guide/requestor.html` },
  progress: { ...SAMPLE.progress, status: SAMPLE_STATE[key] || 'in_progress' },
  ticket_link: `${base}/#/d/smru/t/0042`,
  staff_link: `${base}/#/c`,
  portal_link: `${base}/#/d/smru`,
  login_link: `${base}/#/login`,
});
export const sampleVars = (base, key) => (eventByKey(key)?.who === 'Requestor' ? forRequestor(sampleAll(base, key)) : sampleAll(base, key));

// Values typed by people are cleaned so they can't add buttons or bold to an email.
const clean = v =>
  String(v ?? '')
    .replace(/\[\[/g, '[ [')
    .replace(/\]\]/g, '] ]')
    .replace(/\*\*/g, '* *')
    .replace(/\{\{/g, '{ {');
// Free text typed by people (a note of several lines, a subject): its line breaks are kept inside the template line it
// fills (as \u2028), so the whole note stays in its one box and a line of it can never pass for a label, a box or a button.
const TYPED = new Set(['note', 'description', 'subject', 'location', 'requestor_name', 'actor_name', 'staff_name', 'affected_note']);
const typed = (n, v) =>
  TYPED.has(n)
    ? clean(v)
        .trim()
        .replace(/\s*\r?\n\s*/g, '\u2028')
    : clean(v);
// Replace {{fields}}; a line whose fields are all empty is left out.
export function fill(tpl, vars) {
  return String(tpl || '')
    .split('\n')
    .flatMap(line => {
      const names = [...line.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(m => m[1]);
      const blk = /^\s*\{\{\s*(\w+)\s*\}\}\s*$/.exec(line);
      if (blk && BLOCKS.includes(blk[1])) {
        const x = vars[blk[1]];
        return x && (!Array.isArray(x) || x.length) && (blk[1] !== 'timeline' || tlItems(x).length) ? [`{{${blk[1]}}}`] : [];
      }
      if (names.length && names.every(n => BLOCKS.includes(n) || clean(vars[n]).trim() === '')) return [];
      // "Label: {{field}}" is drawn as a label with its value; a sentence that merely starts like one ("Good news: work on …") stays a sentence
      // and a line that is nothing but typed text is shown as plain words too, whatever it begins with
      const sentence = /^[A-Z][A-Za-z ]{1,24}:\s+(?!\{\{)\S/.test(line),
        only = /^\s*\{\{\s*(\w+)\s*\}\}\s*$/.exec(line);
      return [
        (sentence || (only && TYPED.has(only[1])) ? '\u200b' : '') +
          line.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, n) => (BLOCKS.includes(n) ? '' : typed(n, vars[n]))),
      ];
    })
    .join('\n');
}
// The stored copy of an email that carried a password, once it has been handed over: the password is replaced by dots
// (in the text as typed, as cleaned for the template, and as written into the HTML).
export const maskSecret = (text, pw) =>
  !pw || text == null
    ? text
    : [...new Set([pw, clean(pw), esc(pw), esc(clean(pw))])].sort((a, b) => b.length - a.length).reduce((s, x) => s.split(x).join('••••••'), String(text));
export const unknownVars = (tpl, allowed) => [...new Set([...String(tpl).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(m => m[1]))].filter(n => !allowed.includes(n));
export const templateFor = (cfg, key) => ({ ...(({ subject, body }: Obj) => ({ subject, body }))(eventByKey(key) || {}), ...(cfg.templates[key] || {}) });
// Notices / policies a provider shared with the reply ({ title, url, label }): "Please see:" with each title as a link, placed right
// after the provider's note (the "> {{note}}" line), else before the first button, else at the end. Built here, not from the
// typed values, so the links work while typed text still can't add any.
const sharedLines = list => [
  'Please see:',
  ...list
    .filter(x => /^https?:\/\//.test(x.url))
    .map(
      x =>
        `• [[${clean(x.title)
          .replace(/[|\]\[]/g, ' ')
          .trim()}|${String(x.url).replace(/[\s\]|]/g, '')}]]${x.label ? ` (${clean(x.label)})` : ''}`,
    ),
];
export function renderTemplate(cfg, key, vars) {
  const t = templateFor(cfg, key),
    lines = fill(t.body, vars).split('\n');
  if (Array.isArray(vars.shared) && vars.shared.length) {
    const q = lines.findIndex(l => /^\s*>/.test(l)),
      b = lines.findIndex(l => /^\s*\[\[[^\]]+\]\]\s*$/.test(l));
    lines.splice(q >= 0 ? q + 1 : b >= 0 ? b : lines.length, 0, ...sharedLines(vars.shared));
  }
  // a subject is one line: line breaks and any other control character in a value become a space
  // sign-off: with no person's name (or when the desk's own account acted) the team signs, once
  return {
    subject: fill(t.subject, vars)
      .replace(/\u200b/g, '')
      .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
      .replace(/ {2,}/g, ' ')
      .trim()
      .slice(0, 250),
    body: lines.join('\n').replace(/^\*\*\s*(?:ONE DESK)?\s*\*\* · (.+)$/gim, '**$1**'),
  };
}
// Plain-text version: buttons become "label: link", bold markers dropped.
const STEP_TEXT = { open: 'Open', in_progress: 'In progress', hold: 'On hold', closed: 'Closed', rejected: 'Not accepted' };
// "Latest updates": who did a step. The reader's own steps read "You"; a provider is shown with the team.
const tlWho = (tl, e, requester) =>
  !e.by
    ? ''
    : requester && e.by.requestor && tl.reader && e.by.id === tl.reader
      ? 'You'
      : [e.by.name, e.by.team && `${e.by.team} team`].filter(Boolean).join(', ');
const tlItems = tl => (Array.isArray(tl) ? tl : tl?.items || []);
export const toText = (body, blocks: Obj = {}, requester = false) =>
  String(body)
    .replace(/\u200b/g, '')
    .split('\n')
    .map(line => {
      const b = /^\s*\{\{(\w+)\}\}\s*$/.exec(line)?.[1];
      if (b === 'progress' && blocks.progress) return `Status: ${STEP_TEXT[blocks.progress.status] || blocks.progress.status}. ${nextStep(blocks.progress)}`;
      if (b === 'ticket_details' && blocks.ticket_details)
        return '\nTicket details\n' + blocks.ticket_details.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.map(p => p.url).join(' ') : v}`).join('\n');
      if (b === 'timeline' && blocks.timeline) {
        const tl = blocks.timeline,
          link = requester ? tl.ticket_link : tl.staff_link;
        return (
          '\nLatest updates\n' +
          tlItems(tl)
            .map(
              e =>
                `${[e.at, tlWho(tl, e, requester)].filter(Boolean).join(' · ')} · ${e.title || e.label}${e.body ? `: ${e.body}` : ''}${e.photos?.length ? `\nPhotos: ${e.photos.map(p => p.url).join(' ')}` : ''}`,
            )
            .join('\n') +
          (tl.more && link ? `\nSee all updates: ${link}` : '')
        );
      }
      if (b === 'guide' && blocks.guide) {
        const c = GUIDE_COPY[blocks.guide.kind] || GUIDE_COPY.requestor;
        return `\n${c.title}${/[?.!]$/.test(c.title) ? '' : '.'} ${c.label}: ${blocks.guide.url}`;
      }
      if (b && BLOCKS.includes(b)) return '';
      return line
        .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$1: $2')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/\u2028/g, /^\s*>/.test(line) ? '\n> ' : '\n');
    })
    .join('\n');
// One reassuring sentence about what happens next, per status.
export function nextStep(p) {
  const working = p.escalated_to
    ? `Escalated to ${p.escalated_to}, who is now following it up with the ${p.service} team.`
    : `The ${p.service} team is working on it. Target: ${p.due}.`;
  if (p.suggestion)
    return (
      {
        closed: `Closed${p.closed_at ? ` on ${p.closed_at}` : ''}. Thank you for the suggestion.`,
        rejected: 'The team could not take this suggestion forward this time.',
      }[p.status] ||
      (['in_progress', 'hold'].includes(p.status)
        ? `The ${p.service} team is looking into your suggestion. If they reply, we'll email you.`
        : `The ${p.service} team will read your suggestion. If they reply, we'll email you.`)
    );
  if (p.status === 'open' && p.queue_no)
    return (
      `Today's tickets for the ${p.service} team are full${p.daily_cap ? ` (they take ${p.daily_cap} a day)` : ''}. Your queue number is ${p.queue_no}` +
      `${p.queue_ahead ? `, with ${p.queue_ahead} ticket${p.queue_ahead === 1 ? '' : 's'} ahead of you` : ', you are next'}. It reaches the team on ${p.lands_on}; we'll email you then. Target: ${p.due}.`
    );
  return (
    {
      open: p.escalated_to ? working : `The ${p.service} team has received it and will pick it up shortly. Target: ${p.due}.`,
      in_progress: working,
      hold: `Paused: ${p.hold_reason || 'waiting on something'}.${p.resume_by ? ` Expected to resume by ${p.resume_by}.` : ''} We'll email you when work resumes.`,
      closed: `Completed${p.closed_at ? ` on ${p.closed_at}` : ''}. If it is not fixed, you can ask to reopen it within ${p.reopen_days} days.`,
      rejected: 'This ticket was not accepted. You can raise a new one any time.',
    }[p.status] || ''
  );
}

// The site's public address as email links need it: a plain web address (https://name, with an optional port and folder),
// without a slash at the end. One typed without http(s):// gets https://. Anything else (spaces, quotes, markup) is not used.
export const cleanBase = v => {
  let u = String(v ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  return /^https?:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?(\/[a-z0-9._~-]+)*$/i.test(u) ? u : '';
};
export function mailConfig(defaultBase) {
  const s = getSettings();
  let events: Obj = {};
  try {
    events = JSON.parse(s.mail_events || '{}');
  } catch {
    /* keep defaults */
  }
  let templates: Obj = {};
  try {
    templates = JSON.parse(s.mail_templates || '{}');
  } catch {
    /* keep defaults */
  }
  return {
    templates,
    url: s.pa_url ?? process.env.PA_EMAIL_FLOW_URL ?? '',
    key: s.pa_key ?? process.env.PA_EMAIL_FLOW_KEY ?? '',
    base: cleanBase(s.public_base_url) || cleanBase(process.env.PUBLIC_BASE_URL) || defaultBase,
    sending: s.mail_enabled !== '0',
    events,
    last_ok_at: s.mail_last_ok_at || null,
  };
}
export const eventOn = (cfg, key) => cfg.events[key] !== false;

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Branded, email-client-safe HTML (tables + inline styles). Lines ending in a link become a button.
// Brand lines in every email (Email page → Brand): a strap under the header for everyone; for requesters also the
// ONE strip and the welcome message at the bottom. Empty = not shown.
export const BRAND_DEFAULTS = {
  brand_strap: 'Learn · Live · Grow',
  brand_one: 'ONE = Own · Navigate · Ensure. We own your request, navigate it to the right team, and ensure it is resolved.',
  brand_welcome:
    "Welcome to ONE DESK, St. Mary's own student service centre. We are always working to elevate your academic and learning experience, and to help every student grow into a life-ready professional.",
};
export const brandOf = () => {
  const s = getSettings();
  return Object.fromEntries(Object.keys(BRAND_DEFAULTS).map(k => [k, s[k] ?? BRAND_DEFAULTS[k]]));
};
// The top of every email: the university logo (from the site's public address; it needs https so mail apps load it), then
// the ONE DESK bar with the campus and the strap line (Email page → Brand).
export function emailHead(campus) {
  const br = brandOf(),
    site = cleanBase(getSettings().public_base_url) || cleanBase(process.env.PUBLIC_BASE_URL);
  const logo = /^https:\/\//.test(site) || /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(site + '/') ? `${site}/logo.png` : '';
  return `${logo ? `<tr><td style="background:#ffffff;padding:16px 24px 12px"><img src="${esc(logo)}" width="150" alt="St. Mary's Rehabilitation University" style="display:block;width:150px;max-width:150px;height:auto;border:0"></td></tr>` : ''}
<tr><td style="background:#1e4b8f;padding:18px 24px;color:#ffffff;font-size:16px;font-weight:700;border-bottom:4px solid #f29a1f">ONE DESK${campus ? `<span style="font-weight:400;opacity:.85"> · ${esc(campus)}</span>` : ''}${br.brand_strap ? `<div style="margin-top:6px;font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#f8c77a">${esc(br.brand_strap)}</div>` : ''}</td></tr>`;
}
const WRAP = 'word-break:break-word;overflow-wrap:anywhere'; // a long link wraps; it must not make the email wider than a phone
export function renderEmail({ subject, body, campus, blocks = {}, requester = false }) {
  const br = brandOf();
  // "ONE = Own · …": the capitals O, N, E and the first word stand out
  const oneHtml = esc(br.brand_one)
    .replace(/^(ONE)\b/, '<b style="color:#b45309">$1</b>')
    .replace(/\b(Own|Navigate|Ensure)\b/g, m => `<b style="color:#b45309">${m[0]}</b>${m.slice(1)}`);
  const welcomeHtml = esc(br.brand_welcome).replace(/^(.+?[A-Za-z]{4,}[.!?])(?=\s|$)/, '<b style="color:#1e4b8f">$1</b>'); // first sentence in bold ("St." is not an end)
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(subject || ''),
    ref = m?.[1],
    title = m ? m[2] : subject;
  const bold = h => h.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  // [[Text|link]] inside a sentence becomes a plain link (alone on its line it is a button)
  const links = h =>
    h.replace(/\[\[([^|\]]+)\|\s*(https?:\/\/[^\]\s]+)\s*\]\]/g, '<a href="$2" style="color:#1e4b8f;font-weight:700;text-decoration:underline">$1</a>');
  const html = String(body || '')
    .split('\n')
    .filter(l => l.replace(/\u200b/g, '').trim())
    .map(raw => {
      const sentence = raw.startsWith('\u200b'),
        line = raw.replace(/\u200b/g, ''); // see fill: a sentence, not "Label: value"
      const blk = /^\s*\{\{(\w+)\}\}\s*$/.exec(line)?.[1];
      if (blk && BLOCKS.includes(blk)) return blocks[blk] ? BLOCK_HTML[blk](blocks[blk], requester) : '';
      const btn = /^\s*\[\[([^|\]]+)\|\s*(https?:\/\/[^\]\s]+)\s*\]\]\s*$/.exec(line);
      if (btn)
        return `<p style="margin:18px 0 8px"><a href="${esc(btn[2])}" style="display:inline-block;background:#1e4b8f;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">${esc(btn[1])}</a></p>`;
      const br2 = h => h.replace(/\u2028/g, '<br>'); // the lines of one typed note
      const q = !sentence && /^\s*&gt;\s?([\s\S]*)$/.exec(esc(line)); // "> text": the provider's note, in a highlighted box (all its lines)
      if (q)
        return q[1].trim()
          ? `<div style="margin:12px 0 14px;padding:12px 14px;background:#EEF4FF;border-left:4px solid #1D4ED8;border-radius:0 10px 10px 0;line-height:1.55;${WRAP}">${br2(links(bold(q[1])))}</div>`
          : '';
      const kv = !sentence && /^([A-Z][A-Za-z ]{1,24}):\s+([\s\S]+)$/.exec(line);
      if (kv)
        return `<p style="margin:6px 0;${WRAP}"><span style="color:#8b8fa8">${esc(kv[1])}:</span> <b${/password|ticket/i.test(kv[1]) ? ' style="font-family:Consolas,monospace;font-size:16px"' : ''}>${br2(bold(esc(kv[2])))}</b></p>`;
      return `<p style="margin:0 0 10px;line-height:1.55;${WRAP}">${br2(links(bold(esc(line))))}</p>`;
    })
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;background:#f3f4fb;font-family:'Segoe UI',Arial,sans-serif;color:#1c1d2e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4fb;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;table-layout:fixed;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #eceef5">
${emailHead(campus)}
${requester && br.brand_one ? `<tr><td style="background:#fff8ec;border-bottom:1px solid #fde3b7;padding:9px 24px;font-size:12.5px;line-height:1.5;color:#7a4b05">${oneHtml}</td></tr>` : ''}
<tr><td style="padding:24px 24px 10px">${ref && !/^(ONE Desk|Digest|Morning brief)$/.test(ref) ? `<div style="font:700 12px Consolas,monospace;color:#8b8fa8;letter-spacing:.5px">TICKET ${esc(ref)}</div>` : ''}
<h1 style="font-size:20px;line-height:1.3;margin:6px 0 16px">${esc(title)}</h1>${html}</td></tr>
${requester && br.brand_welcome ? `<tr><td style="padding:6px 24px 18px"><div style="padding:14px 16px;border-radius:12px;background:#f6f7fb;border:1px solid #eceef5;font-size:13px;line-height:1.55;color:#475467">${welcomeHtml}</div></td></tr>` : ''}
<tr><td style="padding:14px 24px;background:#fafbfe;color:#8b8fa8;font-size:12px;line-height:1.5">Automated message from the St. Mary's Group service desk. Please don't reply to this email; use the ticket link to add a note.</td></tr>
</table></td></tr></table></body></html>`;
}

// The guide section's words (the requestor guide is served by the app at /guide/requestor.html).
const GUIDE_COPY = {
  provider: {
    title: 'Your step-by-step guide',
    text: 'How to see your tickets, update them and close them on time, with screenshots and voice in English or Telugu. It takes 2 minutes.',
    label: 'Open the provider guide',
  },
  requestor: {
    title: 'New to ONE Desk?',
    text: 'See how to raise and track a ticket, step by step, in 2 minutes, with voice in English or Telugu.',
    label: 'Open the guide',
  },
};
// Photos in an email: linked pictures 120 px wide that wrap on a phone; a tap opens the full photo.
const photosHtml = list =>
  list
    .map(
      (p, i) =>
        `<a href="${esc(p.url)}" style="display:inline-block;margin:4px 8px 4px 0;text-decoration:none"><img src="${esc(p.url)}" width="120" alt="${esc(p.name || `Photo ${i + 1}`)}" style="display:block;width:120px;max-width:120px;height:auto;border:1px solid #eceef5;border-radius:10px"></a>`,
    )
    .join('');
// Designed sections (email-safe tables, inline styles).
const sectionTitle = t => `<p style="margin:22px 0 8px;font-size:12px;font-weight:700;letter-spacing:.6px;color:#8b8fa8;text-transform:uppercase">${t}</p>`;
const BLOCK_HTML = {
  progress(p) {
    const st = p.status,
      C = { done: '#1e4b8f', open: '#1e4b8f', hold: '#f59e0b', ok: '#1a9a56', bad: '#ef4444', todo: '#d6d8e6' };
    const steps =
      st === 'rejected'
        ? [
            ['Received', 'done'],
            ['Not accepted', 'bad'],
          ]
        : st === 'open' && p.queue_no
          ? [
              ['Received', 'done'],
              [`In queue · No. ${p.queue_no}`, 'hold'],
              ['In progress', 'todo'],
              ['Closed', 'todo'],
            ]
          : [
              ['Received', st === 'open' ? 'open' : 'done'],
              ['In progress', st === 'in_progress' ? 'open' : st === 'open' ? 'todo' : 'done'],
              ...(st === 'hold' ? [['On hold', 'hold']] : []),
              ['Closed', st === 'closed' ? 'ok' : 'todo'],
            ];
    const cur = steps.findIndex(s => s[1] !== 'done');
    const cells = steps
      .map(([label, k], i) => {
        const on = k !== 'todo',
          isCur = i === cur,
          mark = k === 'done' || k === 'ok' ? '&#10003;' : k === 'bad' ? '&#10005;' : String(i + 1);
        return `<td align="center" valign="top" style="padding:0 4px;width:${Math.floor(100 / steps.length)}%">
        <div style="width:30px;height:30px;line-height:30px;border-radius:50%;margin:0 auto;font-size:14px;font-weight:700;background:${on ? C[k] : '#ffffff'};color:${on ? '#ffffff' : '#9aa0b4'};border:2px solid ${C[k]}">${mark}</div>
        <div style="margin-top:6px;font-size:12px;font-weight:${isCur ? 700 : 500};color:${isCur ? '#1c1d2e' : on ? '#1e4b8f' : '#9aa0b4'}">${esc(label)}</div></td>`;
      })
      .join('');
    const tone = {
      open: ['#e8eff9', '#1e4b8f'],
      in_progress: ['#e8eff9', '#1e4b8f'],
      hold: ['#fff3dc', '#a16207'],
      closed: ['#e3f6ec', '#15803d'],
      rejected: ['#fde8e8', '#b91c1c'],
    }[st] || ['#e8eff9', '#1e4b8f'];
    return `${sectionTitle('Progress')}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eceef5;border-radius:12px;padding:16px 8px 12px"><tr>${cells}</tr></table>
      <p style="margin:10px 0 0;padding:12px 14px;border-radius:10px;background:${tone[0]};color:${tone[1]};font-size:14px;line-height:1.5"><b>What happens next:</b> ${esc(nextStep(p))}</p>`;
  },
  ticket_details(rows) {
    return `${sectionTitle('Ticket details')}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eceef5;border-radius:12px;border-collapse:separate;overflow:hidden">${rows
      .map(
        ([k, v], i) =>
          `<tr><td valign="top" style="padding:9px 14px;width:34%;color:#8b8fa8;font-size:13px;${i ? 'border-top:1px solid #f0f1f6;' : ''}">${esc(k)}</td>
       <td valign="top" style="padding:9px 14px;font-size:14px;color:#1c1d2e;${WRAP};${i ? 'border-top:1px solid #f0f1f6;' : ''}${k === 'Ticket' ? 'font-family:Consolas,monospace;font-weight:700;' : ''}">${Array.isArray(v) ? photosHtml(v) : esc(v).replace(/\n/g, '<br>')}</td></tr>`,
      )
      .join('')}</table>`;
  },
  guide(g) {
    const c = GUIDE_COPY[g.kind] || GUIDE_COPY.requestor;
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 8px;background:#fff7ea;border:1px solid #f6d9a8;border-radius:12px"><tr><td style="padding:14px 16px">
      <div style="font-size:15px;font-weight:700;color:#1c1d2e">${esc(c.title)}</div>
      <div style="font-size:14px;color:#3a3b4f;line-height:1.5;margin:4px 0 12px">${esc(c.text)}</div>
      <a href="${esc(g.url)}" style="display:inline-block;background:#f29a1f;color:#1c1d2e;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:10px">${esc(c.label)}</a></td></tr></table>`;
  },
  // Latest updates: one joined line, newest first, a dot coloured by step, who did it, and the note in a soft box.
  // Mail apps without CSS gradients (classic Outlook) show the same rows without the joining line.
  timeline(tl, requester) {
    const items = tlItems(tl),
      n = items.length;
    if (!n) return '';
    const line = 'linear-gradient(90deg,rgba(228,231,236,0) 8px,#E4E7EC 8px,#E4E7EC 10px,rgba(228,231,236,0) 10px)';
    // the line runs from the first dot to the last one: it starts under the newest dot and stops at the oldest
    const rail = i =>
      n === 1
        ? ''
        : `background-image:${line};background-repeat:no-repeat;background-position:0 ${i ? 0 : 10}px;background-size:18px ${i === n - 1 ? '10px' : '100%'};`;
    const link = requester ? tl.ticket_link : tl.staff_link;
    const latest =
      '<span style="display:inline-block;margin-left:6px;padding:0 8px;border-radius:99px;background:#EEF4FF;color:#1D4ED8;font-size:11px;line-height:17px;font-weight:700">Latest</span>';
    return `${sectionTitle('Latest updates')}<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${items
      .map(
        (e, i) =>
          `<tr><td valign="top" width="18" style="width:18px;${rail(i)}"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="10" height="10" bgcolor="${esc(e.tone || '#1e4b8f')}" style="width:10px;height:10px;border:4px solid #ffffff;border-radius:50%;font-size:1px;line-height:10px;mso-line-height-rule:exactly">&nbsp;</td></tr></table></td>
       <td valign="top" style="padding:0 0 ${i === n - 1 ? 2 : 16}px 10px"><div style="font-size:12.5px;line-height:18px;color:#8b8fa8">${esc([e.at, tlWho(tl, e, requester)].filter(Boolean).join(' · '))}${i === 0 && n > 1 ? latest : ''}</div>
       <div style="font-size:14.5px;line-height:1.4;font-weight:700;color:#1c1d2e">${esc(e.title || e.label)}</div>
       ${e.body ? `<div style="margin-top:6px;padding:8px 12px;background:#f6f7fb;border-radius:10px;font-size:14px;line-height:1.5;color:#344054;${WRAP}">${esc(e.body).replace(/\n/g, '<br>')}</div>` : ''}${e.photos?.length ? `<div style="margin-top:6px">${photosHtml(e.photos)}</div>` : ''}</td></tr>`,
      )
      .join('')}</table>
      ${tl.more && link ? `<p style="margin:10px 0 0;font-size:12.5px;line-height:1.5;color:#8b8fa8">Showing the last ${n} updates · <a href="${esc(link)}" style="color:#1e4b8f;font-weight:700;text-decoration:underline">See all on ${requester ? 'your ticket page' : 'the ticket'}</a></p>` : ''}`;
  },
};

// One call to the flow. Returns { ok, status, ms, hint, body }.
export async function postToFlow(cfg, payload) {
  const t0 = Date.now();
  if (!cfg.url) return { ok: false, status: 0, ms: 0, hint: 'No flow URL saved yet.' };
  try {
    const r: any = await guardedFetch(cfg.url, {
      method: 'POST',
      signal: AbortSignal.timeout(20000),
      headers: { 'content-type': 'application/json', 'x-desk-key': cfg.key || '' },
      body: JSON.stringify(payload),
    });
    const body = (await r.text()).slice(0, 300),
      ms = Date.now() - t0;
    const hint = r.ok
      ? r.status === 202
        ? 'Accepted. Add a Response step (200) to the flow so failures are reported back.'
        : 'Delivered to Power Automate.'
      : {
          401: "The secret key doesn't match the one in the flow's Condition step.",
          400: "The flow rejected the data. Check the trigger's JSON schema.",
          404: 'Flow not found. The URL is wrong, or the flow was deleted or turned off.',
          403: 'Not allowed. Set "Who can trigger the flow?" to Anyone.',
          429: 'Power Automate is rate-limiting this flow. Try again in a minute.',
        }[r.status] || `The flow answered ${r.status}. Open the flow's run history for details.`;
    return { ok: r.ok, status: r.status, ms, hint, body };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      ms: Date.now() - t0,
      hint: e.name === 'TimeoutError' ? 'No answer within 20 seconds.' : `Could not reach the URL (${e.message}).`,
    };
  }
}
