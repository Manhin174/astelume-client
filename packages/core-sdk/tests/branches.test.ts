import { branch, branchFamily, branchPagers, demoConversations } from '../src'
import { it, expect } from 'vitest'
it('keeps snapshot edges, fork paging and edited prompts without mutating the original', () => {
  const root = demoConversations()[0]!
  const [q, a] = root.messages
  const original = structuredClone(root)
  const first = branch(root, a!.id, 'b', '2026')
  const second = branch(root, a!.id, 'c', '2026')
  const deeper = branch(first, q!.id, 'd', '2026')
  const rows = [root, first, second, deeper, { ...first, id: 'foreign', gateway: 'other' }]
  first.messages[1]!.content = 'independent'
  expect(root).toEqual(original)
  expect(first.messages[1]).toMatchObject({
    parentId: q!.id,
    branchId: 'b',
    siblingBranchIds: [root.id],
  })
  expect(branchFamily(first, rows).map((n) => n.depth)).toEqual([0, 1, 1, 2])
  expect(branchPagers(first, rows).get(a!.id)).toEqual([root.id, 'b', 'c'])
  expect(branchPagers(first, rows).get(q!.id)).toEqual(['b', 'd'])
  expect(branchPagers(second, [root, second]).get(a!.id)).toEqual([root.id, 'c'])
  deeper.messages[0]!.id = 'edited'
  expect(branchPagers(deeper, rows).get('edited')).toEqual(['b', 'd'])
  expect(branchFamily(second, [deeper, second])).toHaveLength(2)
  const cyclic = { ...root, parentId: first.id }
  expect(branchFamily(first, [first, cyclic])).toHaveLength(2)
  expect(() => branch(root, a!.id, root.id, 'now')).toThrow()
})
