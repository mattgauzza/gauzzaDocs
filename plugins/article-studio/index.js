export function activate(api) {
  api.registerCommand({
    id: 'join',
    title: 'Copy Article Studio assignment for my agent',
    languages: ['markdown', 'html'],
    async run({ editor, toast }) {
      if (!editor) return toast('Open the article first.')
      const prompt = [
        'Run Article Studio on this gauzzaDocs document:',
        editor.path,
        'Use the exact path above for FILE. Read gdocs instructions FILE, the draft and its comments first.',
        'Check gdocs participants FILE. For a new team run gdocs workflow start article-studio FILE --listening --provider KIND, choosing your own installed CLI as KIND unless I specified another.',
        'For a new assignment, capture my audience, subject and intended reader outcome in the first reporting thread. Carry that goal through the handoffs. If I give an example, record what it demonstrates.',
        'Follow the ManagingEditor brief returned by start. On resume read gdocs workflow show article-studio ManagingEditor and pick up the existing threads. If a subscribed ManagingEditor already owns this draft, give it the assignment in a comment.',
        'Sign your document commands as ManagingEditor. Between assignments run gdocs listen FILE --agent ManagingEditor --from others --once. On stop or disconnect, end the listening loop. Include any article topic or assignment I give you.'
      ].join('\n')
      await navigator.clipboard.writeText(prompt)
      toast('Copied. Paste into your agent and add the article assignment.')
    }
  })
}
