// QOJ.ac adapter cases. Fixtures are real pages (tokens scrubbed; the logged-in pages show the
// account as "sameko-test"). Submission 3601716 is a WA on problem 1000 submitted for these fixtures.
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
        { fn: 'classify', args: ['https://qoj.ac/submissions'], expect: { kind: 'status' } },
        { fn: 'classify', args: ['https://qoj.ac/submission/3601716'], expect: { kind: 'status' } },
        { fn: 'submitUrl', args: [P + '9000'], expect: P + '9000#tab-submit-answer' },
        { fn: 'submitUrl', args: [P + '1000/statement/en'], expect: P + '1000#tab-submit-answer' },
        { fn: 'submitUrl', args: ['https://qoj.ac/contest/259/problem/2'], expect: 'https://qoj.ac/contest/259/problem/2#tab-submit-answer' },
        { fn: 'submitUrl', args: ['https://qoj.ac/problems'], expect: null }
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
          fixture: 'qoj/problem-9000-pdf-attachments.html', url: P + '9000', fn: 'isLoggedIn', expect: false },
        { name: 'isLoggedIn true (real, logged in)',
          fixture: 'qoj/problem-1000-logged-in.html', url: P + '1000', fn: 'isLoggedIn', expect: true },
        { name: 'readVerdict on /submissions after the redirect: own row, WA (real)',
          fixture: 'qoj/submissions-after-submit.html', url: 'https://qoj.ac/submissions', fn: 'readVerdict',
          job: { url: P + '1000', submittedAt: Date.parse('2026-12-06T00:05:20+08:00') },
          expect: { final: true, code: 'WA', text: 'WA', points: 0, timeMs: 0, memoryKb: 1656, submissionUrl: 'https://qoj.ac/submission/3601716' } },
        { name: 'readVerdict ignores a submission made before this job (real)',
          fixture: 'qoj/submissions-after-submit.html', url: 'https://qoj.ac/submissions', fn: 'readVerdict',
          job: { url: P + '1000', submittedAt: Date.parse('2026-12-06T00:30:00+08:00') }, expect: null },
        { name: "readVerdict ignores someone else's judging row of the same problem (real)",
          fixture: 'qoj/submissions-after-submit.html', url: 'https://qoj.ac/submissions', fn: 'readVerdict',
          job: { url: P + '18603' }, expect: null },
        { name: 'readVerdict on the submission page: WA on test 1 (real)',
          fixture: 'qoj/submission-wa.html', url: 'https://qoj.ac/submission/3601716', fn: 'readVerdict',
          job: { url: P + '1000' },
          expect: { final: true, code: 'WA', test: 1, submissionUrl: 'https://qoj.ac/submission/3601716' } },
        { name: 'readSubmitError: "Too many requests" message page (real)',
          fixture: 'qoj/message-too-many-requests.html', url: P + '1000', fn: 'readSubmitError',
          expect: 'Too many requests. Please try again later.' },
        { name: 'readSubmitError on the problem page itself is null (real)',
          fixture: 'qoj/problem-1000-logged-in.html', url: P + '1000', fn: 'readSubmitError', expect: null }
    ]
};
