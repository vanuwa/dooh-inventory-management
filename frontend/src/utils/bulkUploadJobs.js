// Every bulk-upload job-type decision the Bulk Upload Jobs tab makes, as pure values and
// functions: vitest runs in the node environment in this repo, so a rule inside the component
// cannot be tested at all.

// The two publisher-owned DOOH job types upstream accepts on POST. Upstream's enum has two more
// (DSP_BUYER, DPO_LINE_ITEM_CREATION), which are not publisher-owned in practice and are offered
// neither for upload nor as a filter; they can still appear under "All job types". The Go proxy
// keeps the same list as listableJobTypes (backend/handlers/bulk_upload_jobs.go) and answers 400
// for any other jobType filter, so a type added here must be added there too.
export const JOB_TYPES = ['PLACEMENT_DOOH', 'DOOH_MULTIPLIER']

export const DEFAULT_JOB_TYPE = 'PLACEMENT_DOOH'

// The empty "All" value sends no jobType parameter at all, so the list holds every type, as it
// did before the filter existed.
export const JOB_TYPE_FILTER_OPTIONS = [
  { value: '', label: 'All job types' },
  ...JOB_TYPES.map((type) => ({ value: type, label: type })),
]

const XLSX_ACCEPT = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// PLACEMENT_DOOH is xlsx only upstream; DOOH_MULTIPLIER also takes CSV. Upstream works out the
// MIME type from the file name, so a browser labelling a .csv as application/vnd.ms-excel still
// gets the CSV path.
export const UPLOAD_FILE_TYPES = {
  PLACEMENT_DOOH: { accept: XLSX_ACCEPT, label: 'File (.xlsx)' },
  DOOH_MULTIPLIER: { accept: `${XLSX_ACCEPT},.csv,text/csv`, label: 'File (.xlsx, .csv)' },
}

// The list query for GET /api/publishers/{id}/bulk-upload-jobs. jobType comes from
// JOB_TYPE_FILTER_OPTIONS, so "All" ('') is the only value that sends no parameter; the proxy
// answers 400 for anything outside JOB_TYPES.
export function jobsQuery({ page, limit, jobType }) {
  let query = `?page=${page}&limit=${limit}`
  if (jobType) query += `&jobType=${encodeURIComponent(jobType)}`
  return query
}

// The multipart `body` part of the upload: owner_object_id is the publisher for both DOOH types.
export function createJobBody(jobType, publisherId) {
  return JSON.stringify({ job_type: jobType, owner_object_id: parseInt(publisherId, 10) })
}
