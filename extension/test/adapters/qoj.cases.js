// QOJ.ac adapter cases. Fixtures are real pages fetched without logging in (tokens scrubbed).
// The attachment zip test (testsFromZip) is in test/run.js: it needs no DOM.
const P = 'https://qoj.ac/problem/';

module.exports = {
    adapter: 'qoj',
    pure: [
        { fn: 'classify', args: [P + '9000'], expect: { kind: 'problem' } },
        { fn: 'classify', args: [P + '9000/'], expect: { kind: 'problem' } },
        { fn: 'classify', args: [P + '1/statement/vi'], expect: { kind: 'problem' } },
        { fn: 'classify', args: ['https://qoj.ac/contest/259/problem/2'], expect: { kind: 'problem' } },
        { fn: 'classify', args: [P + '1/statistics'], expect: { kind: 'other' } },
        { fn: 'classify', args: ['https://qoj.ac/problems'], expect: { kind: 'other' } },
        { fn: 'classify', args: ['https://qoj.ac/contest/259'], expect: { kind: 'other' } },
        { fn: 'classify', args: ['not a url'], expect: { kind: 'other' } },
        { fn: 'submitUrl', args: [P + '9000'], expect: null }
    ],
    dom: [
        { name: 'parseProblem HTML statement, "Input 1" / "Output 1" headings (real 1000)',
          fixture: 'qoj/problem-1000-html-samples.html', url: P + '1000', fn: 'parseProblem',
          expect: { name: '边三连通分量', group: 'QOJ.ac', url: P + '1000', timeLimit: 5000, memoryLimit: 512,
              tests: [
                  { input: '4 5\n0 2\n0 1\n3 0\n2 1\n2 3\n', output: '3\n2 0 2\n1 1\n1 3\n' },
                  { input: '13 21\n4 5\n8 7\n12 3\n3 10\n1 5\n10 2\n0 0\n11 4\n2 12\n9 1\n9 0\n7 8\n7 6\n9 1\n8 2\n12 10\n11 0\n8 6\n3 2\n5 9\n4 11\n',
                    output: '6\n1 0\n3 1 9 5\n4 2 12 3 10\n2 4 11\n1 6\n2 7 8\n' }
              ] } },
        { name: 'parseProblem USACO pre.in / pre.out (real 2000)',
          fixture: 'qoj/problem-2000-usaco-samples.html', url: P + '2000#tab-statement', fn: 'parseProblem',
          expect: { name: 'Cowmistry', url: P + '2000',
              tests: [
                  { input: '1 13\n0 199\n', output: '4280\n' },
                  { input: '6 147\n1 35\n48 103\n125 127\n154 190\n195 235\n240 250\n', output: '267188\n' }
              ] } },
        { name: 'parseProblem PDF statement: no tests in the page (real 9000)',
          fixture: 'qoj/problem-9000-pdf-attachments.html', url: P + '9000', fn: 'parseProblem',
          expect: { name: 'Robby the little robot', group: 'QOJ.ac', timeLimit: 1000, memoryLimit: 256, tests: [] } },
        { name: 'parseProblem contest page (real contest 259 problem 2)',
          fixture: 'qoj/contest-259-problem-2-pdf.html', url: 'https://qoj.ac/contest/259/problem/2', fn: 'parseProblem',
          expect: { name: 'Boat', group: 'QOJ.ac - APIO 2016', timeLimit: 1000, memoryLimit: 512, tests: [] } },
        { name: 'parseProblem statement without samples (real 1)',
          fixture: 'qoj/problem-1-no-samples.html', url: P + '1', fn: 'parseProblem',
          expect: { name: 'I/O Test', memoryLimit: 2048 } },
        { name: 'parseProblem on a non-problem URL is null',
          fixture: 'qoj/problem-1-no-samples.html', url: 'https://qoj.ac/problems', fn: 'parseProblem', expect: null },
        { name: 'isLoggedIn false (real, logged out)',
          fixture: 'qoj/problem-9000-pdf-attachments.html', url: P + '9000', fn: 'isLoggedIn', expect: false }
    ]
};
