# Port slice 43: tasks from 1.0, with subtasks and checklists

1.0's tasks (`industrial_tasks`, `/modules/tasks`) had two lists to tick off, **subtasks** and a **checklist**, which 2.0's lacked. This slice adds both to 2.0 and copies 1.0's tasks. What is copied, and how: `DATA_MIGRATION_1X.md`, Tasks.

## What it does

- A task's page shows Subtasks and Checklist, each with how much is done. The task list shows "2 of 5 items done".
- **Who can change them:** someone who may edit the task adds, ticks and removes items; someone who may complete it can tick them. Both follow the scope of that right.
- Items are fixed once the task is completed, canceled or archived, and on a task a Corrective Action manages.
- Unticked items don't stop a task being completed, as in 1.0.
- Each change is in the task's history. A list holds at most 200 items.

## How it is built

- `20270412100000_s43_task_lists.sql`: `forge_task_items` (server only; an item belongs to a task of its own company and stays on it), the `tasks` module for the copy's switch, and the calendar reminder guard, which now lets the copy give a reminder the task it was about.
- `tasks/itemActions.ts`, `tasks/TaskItems.tsx`, and `taskListsOpen` in `forgeTasks.ts`.

## Tests

- `node apps/web/tests/port-s43-tasks-db.cjs`
- `port-s43-tasks.spec.cjs` (3 browser tests)
- The mapping: `scripts/legacy-migration/forge1xMap.test.cjs`. The copy: `scripts/legacy-migration/legacy-migration-db.cjs`.

## Remaining from 1.0

- **A notice to the person a task is assigned to.** 1.0 sent one when a task was added or reassigned; 2.0 sends none.
- **Acknowledging a task** before starting it. 2.0 has Open and In Progress only.
- Reminder shortcuts on the task's own page (a reminder about a task is set on the Reminders page), and renaming an item (1.0's API allowed it; its screens didn't).
