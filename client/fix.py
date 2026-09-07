import re

with open('src/pages/Applicants.tsx', 'r') as f:
    content = f.read()

# First let's get back to the clean state
import subprocess
subprocess.run(["git", "checkout", "src/pages/Applicants.tsx"])

with open('src/pages/Applicants.tsx', 'r') as f:
    content = f.read()

# Find the loading spinner
spinner_block = """        {loading ? (
          <Spinner label="Loading applicants…" />
        ) : visible.length === 0 ? ("""

new_table_skeleton = """        <div className="overflow-x-auto overflow-y-auto max-h-[800px]" ref={parentRef}>
          <div className="hidden md:block">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-10 border-b border-slate-100 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-5 py-3.5">Applicant</th>
                  <th className="px-5 py-3.5">Year / Major</th>
                  <th className="px-5 py-3.5">Round</th>
                  {isAdmin && <th className="px-5 py-3.5">Status</th>}
                  {showScore && <th className="px-5 py-3.5">Score</th>}
                  {showReviewers && <th className="px-5 py-3.5">Reviewers</th>}
                  {showReferrals && <th className="px-5 py-3.5">Referrals</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  Array.from({ length: 15 }).map((_, i) => (
                    <tr key={i}>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                          <div className="space-y-1.5 flex-1">
                            <Skeleton className="h-4 w-32" />
                            <Skeleton className="h-3 w-24" />
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <Skeleton className="h-4 w-24" />
                      </td>
                      <td className="px-5 py-3.5">
                        <Skeleton className="h-5 w-16 rounded-full" />
                      </td>
                      {isAdmin && (
                        <td className="px-5 py-3.5">
                          <Skeleton className="h-5 w-20 rounded-full" />
                        </td>
                      )}
                      {showScore && (
                        <td className="px-5 py-3.5">
                          <Skeleton className="h-4 w-16" />
                        </td>
                      )}
                      {showReviewers && (
                        <td className="px-5 py-3.5">
                          <div className="flex -space-x-1.5">
                            <Skeleton className="h-6 w-6 rounded-full" />
                            <Skeleton className="h-6 w-6 rounded-full" />
                          </div>
                        </td>
                      )}
                      {showReferrals && (
                        <td className="px-5 py-3.5">
                          <Skeleton className="h-4 w-12" />
                        </td>
                      )}
                    </tr>
                  ))
                ) : visible.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-0 border-b-0">
                      <EmptyState
                        title="No applicants match"
                        hint={
                          isAdmin
                            ? 'Try clearing the search or round filter.'
                            : 'Try clearing your search query.'
                        }
                      />
                    </td>
                  </tr>
                ) : (
                  <>"""

content = content.replace(spinner_block, new_table_skeleton)

# We need to remove the EmptyState that's already below there, since we included it in the table.
# Also remove the opening elements of the table since we already included them.
old_empty_state_and_table_start = """          <EmptyState
            title="No applicants match"
            hint={
              isAdmin
                ? 'Try clearing the search or round filter.'
                : 'Try clearing your search query.'
            }
          />
        ) : (
          <div className="overflow-x-auto overflow-y-auto max-h-[800px]" ref={parentRef}>
            <div className="hidden md:block">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 z-10 border-b border-slate-100 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-5 py-3.5">Applicant</th>
                    <th className="px-5 py-3.5">Year / Major</th>
                    <th className="px-5 py-3.5">Round</th>
                    {isAdmin && <th className="px-5 py-3.5">Status</th>}
                    {showScore && <th className="px-5 py-3.5">Score</th>}
                    {showReviewers && <th className="px-5 py-3.5">Reviewers</th>}
                    {showReferrals && <th className="px-5 py-3.5">Referrals</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">"""

content = content.replace(old_empty_state_and_table_start, "")


# Now close the fragment and list for the mobile
old_table_end = """                  {rowVirtualizer.getVirtualItems().length > 0 && (
                    <tr>
                      <td style={{ height: `${rowVirtualizer.getTotalSize() - rowVirtualizer.getVirtualItems()[rowVirtualizer.getVirtualItems().length - 1].end}px` }} colSpan={7} />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <ul className="block md:hidden divide-y divide-slate-100">
              {visible.map((app) => ("""

new_table_end = """                  {rowVirtualizer.getVirtualItems().length > 0 && (
                    <tr>
                      <td style={{ height: `${rowVirtualizer.getTotalSize() - rowVirtualizer.getVirtualItems()[rowVirtualizer.getVirtualItems().length - 1].end}px` }} colSpan={7} />
                    </tr>
                  )}
                  </>
                )}
                </tbody>
              </table>
            </div>
            <ul className="block md:hidden divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 8 }).map((_, i) => (
                  <li key={i} className="bg-white px-5 py-4">
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-10 w-10 rounded-full shrink-0" />
                      <div className="min-w-0 flex-1 space-y-2">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-3 w-40" />
                        <Skeleton className="h-5 w-24 rounded-full" />
                      </div>
                    </div>
                  </li>
                ))
              ) : visible.map((app) => ("""

content = content.replace(old_table_end, new_table_end)

# Fix the final bracket
old_final_bracket = """              ))}
            </ul>
          </div>
        )}
      </Card>"""

new_final_bracket = """              ))}
            </ul>
          </div>
      </Card>"""

content = content.replace(old_final_bracket, new_final_bracket)


with open('src/pages/Applicants.tsx', 'w') as f:
    f.write(content)

print("Done")
