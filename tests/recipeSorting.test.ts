import assert from 'node:assert/strict'
import { recordShoppingAddition, sortRecipesByShoppingRecency } from '../src/recipeSorting.ts'

const recipes = [
  { id: 'library-first', title: 'Library first' },
  { id: 'older-shopping', title: 'Older shopping recipe' },
  { id: 'library-second', title: 'Library second' },
  { id: 'newer-shopping', title: 'Newer shopping recipe' },
]

const sortedRecipes = sortRecipesByShoppingRecency(recipes, [
  'older-shopping',
  'newer-shopping',
])

assert.deepEqual(
  sortedRecipes.map((recipe) => recipe.id),
  ['newer-shopping', 'older-shopping', 'library-first', 'library-second'],
)
assert.deepEqual(
  recipes.map((recipe) => recipe.id),
  ['library-first', 'older-shopping', 'library-second', 'newer-shopping'],
)

const updatedHistory = recordShoppingAddition(['older-shopping', 'newer-shopping'], 'older-shopping')
assert.deepEqual(updatedHistory, ['newer-shopping', 'older-shopping'])
assert.deepEqual(
  sortRecipesByShoppingRecency(recipes, updatedHistory).map((recipe) => recipe.id),
  ['older-shopping', 'newer-shopping', 'library-first', 'library-second'],
)

console.log('recipe sorting tests passed')
