import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { importRecipeFromUrl } from './recipeImport'
import type { PlannerHistoryEntry } from './shoppingList'

type PersistedIngredient = {
  item: string
  amount: string
  aisle: string
}

type PersistedRecipe = {
  id: string
  title: string
  author: string
  source: string
  image: string
  section: string
  tags: string[]
  time: string
  servings: string
  summary: string
  ingredients: PersistedIngredient[]
  steps: string[]
  notes: string
}

type PersistedPlannerEntry = {
  recipeId: string
  excludedIngredientKeys: string[]
}

type PersistedAppState = {
  importedRecipes: PersistedRecipe[]
  plannedRecipes: PersistedPlannerEntry[]
  plannerHistory: PlannerHistoryEntry[]
  recipeNotes: Record<string, string>
  manualShoppingItems: string[]
  neededShoppingItems: string[]
  completedShoppingItems: string[]
  removedShoppingItems: string[]
  categoryOverrides: Record<string, string>
}

type MiddlewareStack = {
  use: (
    route: string,
    handler: (
      request: IncomingMessage,
      response: ServerResponse,
      next: () => void,
    ) => void | Promise<void>,
  ) => void
}

const defaultPersistedState: PersistedAppState = {
  importedRecipes: [],
  plannedRecipes: [],
  plannerHistory: [],
  recipeNotes: {},
  manualShoppingItems: [],
  neededShoppingItems: [],
  completedShoppingItems: [],
  removedShoppingItems: [],
  categoryOverrides: {},
}

const dataDirectory = process.env.DATA_DIR?.trim() || path.join(process.cwd(), 'data')
const stateFilePath = path.join(dataDirectory, 'app-state.json')

async function readJsonBody(request: NodeJS.ReadableStream) {
  const chunks: Buffer[] = []

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }

  const payload = Buffer.concat(chunks).toString('utf8').trim()

  if (!payload) {
    return {}
  }

  return JSON.parse(payload) as Record<string, unknown>
}

function sendJson(response: ServerResponse, statusCode: number, payload: object) {
  response.statusCode = statusCode
  response.setHeader('Content-Type', 'application/json')
  response.end(JSON.stringify(payload))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeString(value: unknown, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function normalizeStringArray(value: unknown) {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function normalizeIngredient(value: unknown): PersistedIngredient | null {
  if (!isRecord(value)) {
    return null
  }

  return {
    item: normalizeString(value.item),
    amount: normalizeString(value.amount),
    aisle: normalizeString(value.aisle, 'Pantry'),
  }
}

function normalizeRecipe(value: unknown): PersistedRecipe | null {
  if (!isRecord(value)) {
    return null
  }

  const id = normalizeString(value.id).trim()
  const title = normalizeString(value.title).trim()

  if (!id || !title) {
    return null
  }

  return {
    id,
    title,
    author: normalizeString(value.author, 'Unknown source'),
    source: normalizeString(value.source, 'Imported recipe'),
    image: normalizeString(value.image),
    section: normalizeString(value.section, 'Imported'),
    tags: normalizeStringArray(value.tags),
    time: normalizeString(value.time, 'Time not set'),
    servings: normalizeString(value.servings, 'Unspecified yield'),
    summary: normalizeString(value.summary, 'Imported from recipe URL.'),
    ingredients: Array.isArray(value.ingredients)
      ? value.ingredients
          .map(normalizeIngredient)
          .filter((ingredient): ingredient is PersistedIngredient => Boolean(ingredient))
      : [],
    steps: normalizeStringArray(value.steps),
    notes: normalizeString(value.notes),
  }
}

function normalizePlannerEntry(value: unknown): PersistedPlannerEntry | null {
  if (!isRecord(value)) {
    return null
  }

  const recipeId = normalizeString(value.recipeId).trim()

  if (!recipeId) {
    return null
  }

  return {
    recipeId,
    excludedIngredientKeys: normalizeStringArray(value.excludedIngredientKeys),
  }
}

function normalizeRecipeNotes(value: unknown) {
  if (!isRecord(value)) {
    return {}
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .map(([key, note]) => [key, note]),
  )
}

function normalizeStringRecord(value: unknown) {
  if (!isRecord(value)) {
    return {}
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .map(([key, recordValue]) => [key.trim(), recordValue.trim()])
      .filter(([key, recordValue]) => key && recordValue),
  )
}

function normalizePersistedState(value: unknown): PersistedAppState {
  if (!isRecord(value)) {
    return defaultPersistedState
  }

  const plannedRecipes = Array.isArray(value.plannedRecipes)
    ? value.plannedRecipes
        .map(normalizePlannerEntry)
        .filter((entry): entry is PersistedPlannerEntry => Boolean(entry))
    : []

  return {
    importedRecipes: Array.isArray(value.importedRecipes)
      ? value.importedRecipes
          .map(normalizeRecipe)
          .filter((recipe): recipe is PersistedRecipe => Boolean(recipe))
      : [],
    plannedRecipes,
    plannerHistory: Array.isArray(value.plannerHistory)
      ? value.plannerHistory.flatMap((entry): PlannerHistoryEntry[] => {
          if (!isRecord(entry) || typeof entry.recipeId !== 'string' || !entry.recipeId.trim()) {
            return []
          }

          const addedAt = typeof entry.addedAt === 'string' ? Date.parse(entry.addedAt) : NaN
          return [{
            recipeId: entry.recipeId.trim(),
            addedAt: Number.isFinite(addedAt) ? new Date(addedAt).toISOString() : null,
          }]
        })
      : (Array.isArray(value.shoppingRecipeIds)
          ? normalizeStringArray(value.shoppingRecipeIds)
          : plannedRecipes.map(({ recipeId }) => recipeId)
        ).map((recipeId) => ({ recipeId, addedAt: null })),
    recipeNotes: normalizeRecipeNotes(value.recipeNotes),
    manualShoppingItems: normalizeStringArray(value.manualShoppingItems).map((item) => item.trim()).filter(Boolean),
    neededShoppingItems: normalizeStringArray(value.neededShoppingItems).map((item) => item.trim()).filter(Boolean),
    completedShoppingItems: normalizeStringArray(value.completedShoppingItems).map((item) => item.trim()).filter(Boolean),
    removedShoppingItems: normalizeStringArray(value.removedShoppingItems).map((item) => item.trim()).filter(Boolean),
    categoryOverrides: normalizeStringRecord(value.categoryOverrides),
  }
}

async function ensureDataDirectory() {
  await mkdir(dataDirectory, { recursive: true })
}

async function readPersistedState() {
  try {
    const contents = await readFile(stateFilePath, 'utf8')
    return normalizePersistedState(JSON.parse(contents) as unknown)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return defaultPersistedState
    }

    throw error
  }
}

async function writePersistedState(state: PersistedAppState) {
  await ensureDataDirectory()

  const tempFilePath = `${stateFilePath}.tmp`
  await writeFile(tempFilePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  await rename(tempFilePath, stateFilePath)
}

function stateVersion(state: PersistedAppState) {
  return `"${createHash('sha256').update(JSON.stringify(state)).digest('hex')}"`
}

function setStateVersionHeaders(response: ServerResponse, state: PersistedAppState) {
  const version = stateVersion(state)
  response.setHeader('ETag', version)
  // Proxies may rewrite ETag when compressing the response, but not the save version.
  response.setHeader('Pantry-State-Version', version)
}

// Serialize read-modify-write operations and browser saves in this process.
let pendingWrite: Promise<unknown> = Promise.resolve()
function updatePersistedState<T>(update: (current: PersistedAppState) => { state?: PersistedAppState; result: T }) {
  const write = pendingWrite.then(async () => {
    const { state, result } = update(await readPersistedState())
    if (state) await writePersistedState(state)
    return result
  })
  pendingWrite = write.catch(() => {})
  return write
}

function registerAppApiRoutes(middlewares: MiddlewareStack) {
  middlewares.use('/api/import-recipe', async (request, response, next) => {
    if (request.method !== 'POST') {
      next()
      return
    }

    try {
      const { url } = (await readJsonBody(request)) as { url?: string }

      if (!url?.trim()) {
        sendJson(response, 400, { error: 'Paste a recipe URL to import.' })
        return
      }

      const recipe = await importRecipeFromUrl(url.trim())
      sendJson(response, 200, { recipe })
    } catch (error) {
      const message =
        error instanceof SyntaxError
          ? 'Request body must be valid JSON.'
          : error instanceof Error
            ? error.message
            : 'Recipe import failed.'

      sendJson(response, 422, { error: message })
    }
  })

  middlewares.use('/api/state', async (request, response, next) => {
    if (request.method === 'GET') {
      try {
        const state = await readPersistedState()
        setStateVersionHeaders(response, state)
        response.setHeader('Cache-Control', 'no-store')
        sendJson(response, 200, state)
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load saved app state.'
        sendJson(response, 500, { error: message })
      }

      return
    }

    if (request.method === 'PUT') {
      try {
        const body = await readJsonBody(request)
        const state = normalizePersistedState(body)
        const expected = request.headers['if-match']
        const status = await updatePersistedState((current) => {
          if (!expected && process.env.PANTRY_API_TOKEN?.trim()) return { result: 428 }
          if (expected && expected !== stateVersion(current)) return { result: 412 }
          if (!Array.isArray(body.plannerHistory)) {
            const currentPlanIds = new Set(current.plannedRecipes.map(({ recipeId }) => recipeId))
            const addedAt = new Date().toISOString()
            state.plannerHistory = [
              ...current.plannerHistory,
              ...state.plannedRecipes
                .filter(({ recipeId }) => !currentPlanIds.has(recipeId))
                .map(({ recipeId }) => ({ recipeId, addedAt })),
            ]
          }
          return { state, result: 200 }
        })
        if (status !== 200) {
          sendJson(response, status, { error: 'Saved data changed or your tab is out of date. Copy any unsaved edits, then reload Pantry Pages.' })
          return
        }
        setStateVersionHeaders(response, state)
        sendJson(response, 200, { ok: true })
      } catch (error) {
        const message =
          error instanceof SyntaxError
            ? 'Request body must be valid JSON.'
            : error instanceof Error
              ? error.message
              : 'Unable to save app state.'

        sendJson(response, 500, { error: message })
      }

      return
    }

    next()
  })
}

export { registerAppApiRoutes, readPersistedState, updatePersistedState }
