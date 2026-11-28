/**
 * Parse the adjacency-list rows used by graph test inputs.
 *
 * This module deliberately has no DOM or app dependencies so the graph reader can use it
 * from both the renderer and focused Node tests.
 */

'use strict';

function edgeKey(from, to, weight) {
    // Matrix parsing compares numeric weights, so 7 and 7.0 are the same mirror. The edge
    // itself still carries the first token's original text for display/editing.
    return JSON.stringify([from, to, weight === undefined ? null : Number(weight)]);
}

/**
 * Parse one adjacency-list row per vertex.
 *
 * A row is `k v1 v2 ...` for unweighted edges, or `k v1 w1 v2 w2 ...` for weighted edges.
 * Vertex IDs are converted from the requested input base to zero-based graph IDs while weight
 * tokens stay exactly as supplied.
 *
 * @param {Array<{line:number,text:string}>} rows Non-empty, trimmed input rows
 * @param {Object} options
 * @param {number} options.count Number of vertices represented by the rows
 * @param {number} [options.base=0] Input vertex numbering base (0 or 1)
 * @param {boolean} [options.directed=false] Keep both directions when true
 * @param {number} [options.limit=Infinity] Maximum number of returned edges
 * @param {Function} options.integer Parse an integer token, returning NaN when invalid
 * @param {Function} options.isWeight Validate a weight token
 * @returns {{edges:Array<{from:number,to:number,weight?:string}>,badRows:Array<{line:number,text:string}>,truncated:boolean,distinctive:boolean}}
 */
function parseRows(rows, {
    count,
    base = 0,
    directed = false,
    limit = Infinity,
    integer,
    isWeight,
} = {}) {
    const source = Array.isArray(rows) ? rows : [];
    const vertexCount = Number.isSafeInteger(count) && count >= 0 ? count : source.length;
    const numberingBase = base === 1 ? 1 : 0;
    const edgeLimit = Number.isSafeInteger(limit) && limit >= 0 ? limit : Infinity;
    const edges = [];
    const badRows = [];
    const waiting = new Map();
    let distinctive = false;
    let truncated = false;

    // The caller frames the vertex rows. Ignore any trailing content beyond `count`; it belongs
    // to the next section of the test input (queries, labels, etc.), not to another vertex.
    const vertexRows = source.slice(0, vertexCount);
    outer: for (let index = 0; index < vertexRows.length; index++) {
        const row = vertexRows[index];
        const text = row && typeof row.text === 'string' ? row.text : '';
        const fields = text ? text.split(/\s+/) : [];
        const degree = fields.length > 0 ? integer(fields[0]) : NaN;
        const validDegree = Number.isSafeInteger(degree) && degree >= 0;
        const unweighted = validDegree && fields.length === degree + 1;
        const weighted = validDegree && fields.length === 1 + degree * 2;
        let valid = unweighted || weighted;

        // Validate a whole row before adding any of its edges, so malformed rows never leave
        // a partially parsed adjacency list behind.
        const endpoints = [];
        const weights = weighted ? [] : null;
        if (valid) {
            for (let edgeIndex = 0; edgeIndex < degree; edgeIndex++) {
                const endpoint = integer(fields[weighted ? 1 + edgeIndex * 2 : 1 + edgeIndex]);
                const to = endpoint - numberingBase;
                if (!Number.isSafeInteger(endpoint) || to < 0 || to >= vertexCount) {
                    valid = false;
                    break;
                }

                endpoints.push(to);
                if (weighted) {
                    const weight = fields[2 + edgeIndex * 2];
                    if (!isWeight(weight)) {
                        valid = false;
                        break;
                    }
                    weights.push(weight);
                }
            }
        }

        if (!valid) {
            badRows.push(row);
            continue;
        }

        if (degree === 0 || fields.length > 3) distinctive = true;
        for (let edgeIndex = 0; edgeIndex < endpoints.length; edgeIndex++) {
            const to = endpoints[edgeIndex];
            const weight = weighted ? weights[edgeIndex] : undefined;

            if (directed || index === to) {
                if (edges.length >= edgeLimit) {
                    truncated = true;
                    break outer;
                }
                edges.push({ from: index, to, weight });
                continue;
            }

            const reverse = edgeKey(to, index, weight);
            const mirrored = waiting.get(reverse) || 0;
            if (mirrored > 0) {
                if (mirrored === 1) waiting.delete(reverse);
                else waiting.set(reverse, mirrored - 1);
                continue;
            }

            if (edges.length >= edgeLimit) {
                truncated = true;
                break outer;
            }
            edges.push({ from: index, to, weight });
            const key = edgeKey(index, to, weight);
            waiting.set(key, (waiting.get(key) || 0) + 1);
        }
    }

    return {
        edges,
        badRows,
        truncated,
        distinctive,
    };
}

const GraphAdjacencyList = { parseRows };

if (typeof module !== 'undefined' && module.exports) module.exports = GraphAdjacencyList;
else window.GraphAdjacencyList = GraphAdjacencyList;
