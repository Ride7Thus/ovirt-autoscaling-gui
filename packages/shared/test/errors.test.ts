import { describe, expect, it } from 'vitest';
import { ApiError, errorMessage, instanceName, lifecycleState } from '../src';

describe('ApiError', () => {
  it('takes the message of the backend', () => {
    const e = ApiError.fromBody(409, { detail: 'Group is in its scaling cooldown' });
    expect(e.message).toBe('Group is in its scaling cooldown');
    expect(e.title).toBe('Conflict');
  });
  it('joins the problems of a request outside the schema', () => {
    const e = ApiError.fromBody(422, {
      detail: [
        { loc: ['body', 'max_size'], msg: 'Input should be greater than or equal to 0', type: 'greater_than_equal' },
        { loc: ['body'], msg: 'min_size must not exceed max_size', type: 'value_error' },
      ],
    });
    expect(e.message).toBe('max_size: Input should be greater than or equal to 0; min_size must not exceed max_size');
  });
  it('falls back to the text or the status', () => {
    expect(ApiError.fromBody(502, 'bad gateway').message).toBe('bad gateway');
    expect(ApiError.fromBody(500, null).message).toBe('HTTP 500');
    expect(errorMessage(new Error('x'))).toBe('x');
  });
});

describe('instances', () => {
  it('lifecycle state', () => {
    expect(lifecycleState({ status: 'up', provisioned: true })).toBe('InService');
    expect(lifecycleState({ status: 'image_locked', provisioned: false })).toBe('Pending');
    expect(lifecycleState({ status: 'up', provisioned: false })).toBe('Pending');
    expect(lifecycleState({ status: 'terminating', provisioned: true })).toBe('Terminating');
    expect(lifecycleState({ status: 'failed', provisioned: false })).toBe('Failed');
  });
  it('VM name from the naming template', () => {
    expect(instanceName('web', '0b5e1c2a-3d4f-4a6b-8c9d-0e1f2a3b4c5d')).toBe('web-3b4c5d');
  });
});
