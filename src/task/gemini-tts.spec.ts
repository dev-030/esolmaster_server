import { speechRequest } from './gemini-tts';

describe('speechRequest', () => {
  const dialogue = [
    { voice: 'gf_achernar', text: 'Can I help you?' },
    { voice: 'gm_algenib', text: 'Yes, please.' },
    { voice: 'gf_achernar', text: 'Here you are.' },
  ];

  it('3.1 gets a British style note and Speaker labels in one text part', () => {
    const body: any = speechRequest('gemini-3.1-flash-tts-preview', dialogue, 0.9);
    const text = body.contents[0].parts[0].text;
    expect(text).toContain('British accent');
    expect(text).toContain('a little slowly');
    expect(text).toContain('Speaker1: Can I help you?\nSpeaker2: Yes, please.\nSpeaker1: Here you are.');
    expect(body.generationConfig.speechConfig.multiSpeakerVoiceConfig.speakerVoiceConfigs).toEqual([
      { speaker: 'Speaker1', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Achernar' } } },
      { speaker: 'Speaker2', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Algenib' } } },
    ]);
  });

  it('3.8 gets one tagged part per line, en-GB and no style note', () => {
    const body: any = speechRequest('gemini-3.8-flash-lite-tts', dialogue, 1);
    expect(body.contents[0].parts).toEqual([
      { text: 'Can I help you?', speechMetadata: { speaker: 'Speaker1' } },
      { text: 'Yes, please.', speechMetadata: { speaker: 'Speaker2' } },
      { text: 'Here you are.', speechMetadata: { speaker: 'Speaker1' } },
    ]);
    expect(body.generationConfig.speechConfig.languageCode).toBe('en-GB');
  });

  it('one voice uses a single voice config', () => {
    const body: any = speechRequest('gemini-3.8-flash-lite-tts', [{ voice: 'gm_puck', text: 'Hello.' }], 1);
    expect(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Puck');
    expect(body.contents[0].parts).toEqual([{ text: 'Hello.' }]);
  });
});

describe('speechRequest accents', () => {
  it('an American voice asks for an American accent and en-US', () => {
    const one: any = speechRequest('gemini-3.1-flash-tts-preview', [{ voice: 'uf_kore', text: 'Hi.' }], 1);
    expect(one.contents[0].parts[0].text).toContain('American accent');
    expect(one.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore');
    const lite: any = speechRequest('gemini-3.8-flash-lite-tts', [{ voice: 'um_puck', text: 'Hi.' }], 1);
    expect(lite.generationConfig.speechConfig.languageCode).toBe('en-US');
  });

  it('a mixed dialogue names each speaker\'s accent', () => {
    const body: any = speechRequest(
      'gemini-3.1-flash-tts-preview',
      [{ voice: 'gf_kore', text: 'Hello.' }, { voice: 'um_puck', text: 'Hi.' }],
      1,
    );
    expect(body.contents[0].parts[0].text).toContain('Speaker1 uses a natural, standard southern British accent');
    expect(body.contents[0].parts[0].text).toContain('Speaker2 uses a natural, standard American accent');
  });
});
