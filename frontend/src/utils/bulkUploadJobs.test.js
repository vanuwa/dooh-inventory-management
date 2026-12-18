import { describe, it, expect } from 'vitest'
import {
  JOB_TYPES,
  DEFAULT_JOB_TYPE,
  JOB_TYPE_FILTER_OPTIONS,
  UPLOAD_FILE_TYPES,
  jobsQuery,
  createJobBody,
} from './bulkUploadJobs.js'

describe('job types', () => {
  it('offers exactly the two DOOH types and defaults to PLACEMENT_DOOH', () => {
    expect(JOB_TYPES).toEqual(['PLACEMENT_DOOH', 'DOOH_MULTIPLIER'])
    expect(DEFAULT_JOB_TYPE).toBe('PLACEMENT_DOOH')
    expect(JOB_TYPES).toContain(DEFAULT_JOB_TYPE)
  })

  it('starts the filter with "All" and follows it with exactly the two types', () => {
    expect(JOB_TYPE_FILTER_OPTIONS[0]).toEqual({ value: '', label: 'All job types' })
    expect(JOB_TYPE_FILTER_OPTIONS.slice(1).map((o) => o.value)).toEqual(JOB_TYPES)
    expect(JOB_TYPE_FILTER_OPTIONS).toHaveLength(3)
  })
})

describe('UPLOAD_FILE_TYPES', () => {
  it('has an entry for every job type', () => {
    for (const type of JOB_TYPES) {
      expect(UPLOAD_FILE_TYPES[type]).toBeDefined()
      expect(UPLOAD_FILE_TYPES[type].accept).toBeTruthy()
      expect(UPLOAD_FILE_TYPES[type].label).toBeTruthy()
    }
  })

  it('accepts and labels xlsx only for PLACEMENT_DOOH', () => {
    const { accept, label } = UPLOAD_FILE_TYPES.PLACEMENT_DOOH
    expect(accept).toBe('.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(accept).not.toContain('csv')
    expect(label).toBe('File (.xlsx)')
  })

  it('accepts and labels xlsx and csv for DOOH_MULTIPLIER', () => {
    const { accept, label } = UPLOAD_FILE_TYPES.DOOH_MULTIPLIER
    expect(accept.split(',')).toEqual([
      '.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.csv',
      'text/csv',
    ])
    expect(label).toBe('File (.xlsx, .csv)')
  })
})

describe('jobsQuery', () => {
  const base = { page: 3, limit: 20 }

  it('omits jobType for "All", null, undefined and whitespace', () => {
    for (const jobType of ['', null, undefined, '   ']) {
      expect(jobsQuery({ ...base, jobType })).toBe('?page=3&limit=20')
    }
  })

  it('appends each job type', () => {
    for (const jobType of JOB_TYPES) {
      expect(jobsQuery({ ...base, jobType })).toBe(`?page=3&limit=20&jobType=${jobType}`)
    }
  })

  it('sends a padded value trimmed', () => {
    expect(jobsQuery({ ...base, jobType: ' DOOH_MULTIPLIER ' })).toBe('?page=3&limit=20&jobType=DOOH_MULTIPLIER')
  })

  it('encodes the value', () => {
    expect(jobsQuery({ ...base, jobType: 'A&B=C' })).toBe('?page=3&limit=20&jobType=A%26B%3DC')
  })
})

describe('createJobBody', () => {
  it('carries the chosen type and a numeric owner_object_id', () => {
    for (const type of JOB_TYPES) {
      const body = JSON.parse(createJobBody(type, '1234'))
      expect(body).toEqual({ job_type: type, owner_object_id: 1234 })
      expect(typeof body.owner_object_id).toBe('number')
    }
  })
})
