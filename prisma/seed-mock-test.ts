// Creates a complete Entry 1 mock test (all four skills) as a DRAFT, with Kokoro audio.
// Run: npx tsx prisma/seed-mock-test.ts   (needs Kokoro on KOKORO_TTS_URL; re-running skips if it exists)
import 'dotenv/config';
import { PrismaService } from 'src/database/prisma.service';
import { CloudinaryProvider } from 'src/upload/cloudinary.provider';
import { UploadService } from 'src/upload/upload.service';
import { TtsService } from 'src/task/tts.service';
import { MockGradingService } from 'src/mock-test/mock-grading.service';
import { MockTestService } from 'src/mock-test/mock-test.service';

const TITLE = 'Entry 1 Mock Exam — Everyday Life';
const VOICE = 'bf_emma';

const mcq = (id: string, question: string, options: string[], correctIndex: number, extra = {}) => ({
  id, type: 'MCQ', config: { question, options, correctIndex, marks: 1, ...extra },
});
const trueFalse = (id: string, question: string, answer: boolean) => ({
  id, type: 'TRUE_FALSE', config: { question, options: ['TRUE', 'FALSE'], correctIndex: answer ? 0 : 1, marks: 1 },
});
const short = (id: string, question: string, answer: string) => ({
  id, type: 'QUESTION_ANSWER', config: { question, answer, marks: 1 },
});
const open = (id: string, question: string, marks: number, keywords: string[], rubric: string, extra = {}) => ({
  id, type: 'QUESTION_ANSWER', config: { question, marks, keywords, rubric, ...extra },
});

const LISTENING_SCRIPT =
  'Hello, this is Sarah from Park Lane Medical Centre. This message is for Mr Ali Hassan. ' +
  'Your appointment with Doctor Green is on Thursday, the twelfth of March, at ten thirty in the morning. ' +
  'Please come ten minutes early, and bring your blue appointment card. ' +
  'If you cannot come, please call us on 0161 496 0732. Thank you. Goodbye.';

const READING_NOTICE = `
<h3>Riverside Community Centre</h3>
<p><strong>Free English Conversation Club</strong></p>
<p>Do you want to practise speaking English? Come and meet new people!</p>
<ul>
  <li><strong>When:</strong> every Tuesday, 6pm to 7.30pm</li>
  <li><strong>Where:</strong> Room 4, first floor</li>
  <li><strong>Cost:</strong> free</li>
  <li><strong>Bring:</strong> a notebook and a pen</li>
</ul>
<p>Children can stay in the play room on the ground floor.</p>
<p>To join, phone Maria on 0161 496 0815 or visit the reception desk.</p>`.trim();

async function main() {
  const prisma = new PrismaService();
  const upload = new UploadService(CloudinaryProvider.useFactory() as any);
  const tts = new TtsService(prisma, upload);
  const mocks = new MockTestService(prisma, upload, new MockGradingService());

  try {
    const existing = await prisma.mockTest.findFirst({ where: { title: TITLE }, select: { id: true } });
    if (existing) {
      console.log(`Already exists: ${existing.id} — nothing to do.`);
      return;
    }
    const admin = await prisma.user.findFirst({ where: { role: 'admin' }, select: { id: true } });
    if (!admin) throw new Error('No admin user found');

    const say = async (text: string, speed = 1, style = 'normal') =>
      ((await tts.generate(text, VOICE, false, speed, style)) as { audioUrl: string }).audioUrl;
    // Speaking questions are read aloud to the learner, like an examiner would.
    const spoken = async (q: ReturnType<typeof open>) => ({
      ...q, config: { ...q.config, readAloud: true, audioUrl: await say(q.config.question) },
    });

    console.log('Generating listening audio with Kokoro…');
    const listeningAudio = await say(LISTENING_SCRIPT, 0.9, 'calm');
    const l6 = mcq('l6', 'How early should Mr Hassan arrive?', ['5 minutes early', '10 minutes early', '30 minutes early'], 1);

    const dto: any = {
      title: TITLE,
      description:
        'A full practice exam at Entry 1: listening, reading, writing and speaking. Topics: a doctor\'s appointment, a community notice, writing to a friend and talking about yourself.',
      entryType: 'ENTRY1',
      durationMinutes: 55,
      passMark: 60,
      sections: [
        {
          skill: 'LISTENING',
          title: 'Listening — A phone message',
          instructions: 'Listen to the phone message. You can play it two times. Then answer the questions.',
          timeLimit: 12,
          content: {
            mode: 'INLINE',
            audioUrl: listeningAudio,
            questions: [
              mcq('l1', 'Who is the message for?', ['Sarah', 'Ali Hassan', 'Doctor Green'], 1),
              mcq('l2', 'What day is the appointment?', ['Tuesday', 'Thursday', 'Saturday'], 1),
              mcq('l3', 'What time is the appointment?', ['10.00am', '10.30am', '11.30am'], 1),
              trueFalse('l4', 'Mr Hassan must bring his blue appointment card.', true),
              trueFalse('l5', 'The appointment is in the afternoon.', false),
              { ...l6, config: { ...l6.config, readAloud: true, audioUrl: await say(l6.config.question) } },
            ],
          },
        },
        {
          skill: 'READING',
          title: 'Reading — A community notice',
          instructions: 'Read the notice. Then answer the questions.',
          timeLimit: 15,
          content: {
            mode: 'INLINE',
            context: { content: READING_NOTICE },
            questions: [
              mcq('r1', 'What is the notice about?', ['A free English club', 'A job at the centre', "A children's party"], 0),
              mcq('r2', 'What day is the club?', ['Monday', 'Tuesday', 'Friday'], 1),
              trueFalse('r3', 'The club costs £5.', false),
              trueFalse('r4', 'Children can stay in the play room.', true),
              short('r5', 'Which room is the club in? Write the number.', '4'),
              mcq('r6', 'What do you need to bring?', ['A dictionary', 'A notebook and a pen', 'Some food'], 1),
              short('r7', 'Who can you phone to join? Write the name.', 'Maria'),
            ],
          },
        },
        {
          skill: 'WRITING',
          title: 'Writing — An email and your weekend',
          instructions: 'Write your answers in full sentences. Use capital letters and full stops.',
          timeLimit: 20,
          content: {
            mode: 'INLINE',
            questions: [
              open(
                'w1',
                'Your friend Sam wants to come to the English club with you. Write a short email to Sam. Tell Sam what day the club is, what time it starts and what to bring.',
                5,
                ['Tuesday', '6', 'notebook', 'pen'],
                'Award marks for: the day (Tuesday); the start time (6pm); what to bring (a notebook and a pen); a greeting and an ending; simple sentences with capital letters and full stops.',
                { wordLimit: 40 },
              ),
              open(
                'w2',
                'Write about your weekend. Write 3 or 4 sentences. Say what you did and who you were with.',
                5,
                ['weekend', 'with'],
                'Award marks for: says what they did; says who they were with; 3 or 4 sentences; mostly correct past tense; capital letters and full stops.',
                { wordLimit: 40 },
              ),
            ],
          },
        },
        {
          skill: 'SPEAKING',
          title: 'Speaking — About you',
          instructions: 'Listen to each question. Press record and answer in full sentences.',
          timeLimit: 8,
          content: {
            mode: 'INLINE',
            questions: await Promise.all([
              spoken(open('s1', 'What is your name, and where are you from?', 3, ['name', 'from'],
                'Award marks for: gives their name; says where they are from; answers in full sentences.',
                { prepSeconds: 10, speakSeconds: 30 })),
              spoken(open('s2', 'Tell me about your family.', 3, ['family'],
                'Award marks for: names at least two family members; gives one detail (age, job or where they live); full sentences.',
                { prepSeconds: 10, speakSeconds: 45 })),
              spoken(open('s3', 'What do you like doing in your free time? Why?', 4, ['like', 'because'],
                'Award marks for: names an activity; gives a reason (because…); two or more connected sentences; clear vocabulary.',
                { prepSeconds: 15, speakSeconds: 60 })),
            ]),
          },
        },
      ],
    };

    const mock = await mocks.create(dto, admin.id);
    const marks = mock.sections.length;
    console.log(`Created DRAFT mock ${mock.id} with ${marks} sections.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
