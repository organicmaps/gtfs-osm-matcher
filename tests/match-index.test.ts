import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterCode, parseIndex } from '../src/services/matchIndex';

test('cluster separation preserves the match category and combines with other flags', () => {
    const { rows, skipped } = parseIndex([
        'gtfs:id\tkind\tstrategies\ttype\tlon\tlat\tbyte_start\tbyte_end',
        'a\tmat\t1028\tmat\t1\t2\t3\t4',
        'b\tmat\t4\tmat\t1\t2\t5\t6',
        'c\tmat\t1536\tmat\t1\t2\t7\t8',
        'd\tclu\t256\tmat\t1\t2\t9\t10',
    ].join('\n'));
    assert.equal(skipped, 0);
    assert.deepEqual(rows.map(row => row.code), ['mat', 'mat', 'mat', 'clu']);
    assert.deepEqual(rows.map(filterCode), ['sep', 'mat', 'sep', 'clu']);
    assert.equal(rows[0].dissolutionPlanned, false);
    assert.equal(rows[0].dissolutionDeclined, false);
    assert.equal(rows[2].dissolutionDeclined, true);
});

test('legacy separated stops remain filterable without a strategies column', () => {
    const { rows } = parseIndex([
        'gtfs:id\tstatus_detailed\ttype\tlon\tlat\tbyte_start\tbyte_end',
        'a\tsep\tmat\t1\t2\t3\t4',
        'b\tmnm\tmat\t1\t2\t5\t6',
    ].join('\n'));
    assert.deepEqual(rows.map(row => row.code), ['mat', 'mnm']);
    assert.deepEqual(rows.map(filterCode), ['sep', 'mnm']);
});
