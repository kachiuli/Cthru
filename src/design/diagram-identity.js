/** Decide whether a portable intended diagram belongs to the active checkout. */
export function diagramCompatibility(saved = {}, current = {}, confirmed = false) {
  if (saved.remote && current.remote) {
    return saved.remote === current.remote
      ? {compatible:true, detail:'Repository origin matched.'}
      : {compatible:false, detail:'Repository origin differs.'};
  }
  if (saved.localId && current.localId && saved.localId === current.localId)
    return {compatible:true, detail:'The intended diagram belongs to this exact local checkout.'};
  // Version 1 documents used a path-derived ID. It proves identity only in
  // the checkout where the document was created.
  if ((!saved.localId || !current.localId) && saved.id && current.id && saved.id === current.id)
    return {compatible:true, detail:'Exact local repository identity matched.'};
  if (saved.snapshotRevision && current.snapshotRevision &&
      saved.snapshotRevision === current.snapshotRevision)
    return {compatible:true, detail:'Exact source snapshot matched.'};
  if (saved.anchor && current.anchor && saved.anchor === current.anchor) {
    if (confirmed) return {compatible:true, confirmed:true,
      detail:'Package layout matched and this checkout was explicitly confirmed.'};
    return {compatible:false, confirmable:true,
      detail:'The package layout matches, but layout alone cannot prove repository identity.'};
  }
  return {compatible:false, detail:saved.name === current.name
    ? 'Repository names match, but no portable source identity matches.'
    : 'The intended diagram belongs to a different repository.'};
}
