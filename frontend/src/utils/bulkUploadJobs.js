// Every bulk-upload job-type decision the Bulk Upload Jobs tab makes, as pure values and
// functions: vitest runs in the node environment in this repo, so a rule inside the component
// cannot be tested at all.

const XLSX_ACCEPT = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// The file input's accept and row label per job type. PLACEMENT_DOOH is xlsx only upstream;
// DOOH_MULTIPLIER also takes CSV. Upstream works out the MIME type from the file name, so a
// browser labelling a .csv as application/vnd.ms-excel still gets the CSV path.
export const UPLOAD_FILE_TYPES = {
  PLACEMENT_DOOH: { accept: XLSX_ACCEPT, label: 'File (.xlsx)' },
  DOOH_MULTIPLIER: { accept: `${XLSX_ACCEPT},.csv,text/csv`, label: 'File (.xlsx, .csv)' },
}

// The two publisher-owned DOOH job types upstream accepts on POST, derived from
// UPLOAD_FILE_TYPES so a type can never be offered without its file rules. Upstream's enum has
// two more (DSP_BUYER, DPO_LINE_ITEM_CREATION), which are not publisher-owned in practice and are
// offered neither for upload nor as a filter; they can still appear under "All job types".
export const JOB_TYPES = Object.keys(UPLOAD_FILE_TYPES)

export const DEFAULT_JOB_TYPE = 'PLACEMENT_DOOH'

// The grid filter's "All" value: the landing default and what a successful upload resets to.
// It sends no jobType parameter at all, so the list holds every type, as it did before the
// filter existed.
export const ALL_JOB_TYPES_FILTER = ''

export const JOB_TYPE_FILTER_OPTIONS = [
  { value: ALL_JOB_TYPES_FILTER, label: 'All job types' },
  ...JOB_TYPES.map(type => ({ value: type, label: type })),
]

// The list query for GET /api/publishers/{id}/bulk-upload-jobs. jobType comes from
// JOB_TYPE_FILTER_OPTIONS, so "All" ('') is the only value that sends no parameter; the proxy
// forwards any other value as-is and upstream answers 400 for a type it does not know.
export function jobsQuery({ page, limit, jobType }) {
  let query = `?page=${page}&limit=${limit}`
  if (jobType) query += `&jobType=${encodeURIComponent(jobType)}`
  return query
}

// The multipart `body` part of the upload: owner_object_id is the publisher for both DOOH types.
export function createJobBody(jobType, publisherId) {
  return JSON.stringify({ job_type: jobType, owner_object_id: parseInt(publisherId, 10) })
}
