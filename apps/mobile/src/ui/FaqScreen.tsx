/**
 * The FAQ, under Account: how getting paid and
 * paying work, how a payment comes to count as paid, and what the links and
 * the account can do. Account's "What you're trusting" says what is trusted
 * and stops; the how and the why are here, so that block can stay short.
 *
 * The rule is the same for both: every answer states what the code does
 * today, and changes with it. The map above TrustModel in AccountPages.tsx
 * names the code behind each claim. Two answers rest on the world outside
 * the code and say when they were last checked: which wallets' connections
 * Sattle has been used with, and which Lightning address providers give a
 * verify link (LUD-21), found by asking each of them for an invoice.
 *
 * `ways` is what Account shows: the ways to pay they use, and anything they
 * have set up. Someone who never chose bitcoin isn't given the Lightning
 * questions, nor someone who never chose rupees the UPI ones, and the
 * questions that remain are worded for what they do use. Someone who uses
 * dollars or rials gets how such a group is settled: by marking it, or over Lightning if they use
 * bitcoin too. Nostr goes with
 * bitcoin (showsNostr): without it, the account answers leave out signing in
 * with a Nostr key and the group's backup on relays. Scanning a bill is there
 * for someone who uses rupees, on a phone that can (scansBills).
 *
 * Questions are closed until tapped, so the screen reads as a list of
 * questions rather than a wall of text.
 */

import React, { useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';

import { isBitcoin, settledByMarking, type PayWays } from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { billScanner } from '../bill/scanner';
import { scansBills } from '../bill/useBillScan';
import { useCurrencyPrefs, useShowsNostr } from '../prefs/useCurrencyPrefs';
import { homeWidgets } from '../widgets/homeWidgets';
import { currencyNames, markedKind } from './CurrencyPicker';
import { Card, Divider, Screen, SectionLabel } from './primitives';
import { makeStyles, space, type } from './theme';

export interface FaqScreenProps {
  onBack: () => void;
  /** Which ways to pay the reader is shown: what they use, and what they have set up. */
  ways: PayWays;
}

interface Faq {
  question: string;
  /** Paragraphs. */
  answer: string[];
}

/** When the lists of wallets below were last checked against the wallets themselves. */
const WALLETS_CHECKED = 'October 2026';

/**
 * An iPhone only finds the UPI apps it knows to look for, and hears nothing back from one
 * (UpiPanel), so its UPI answers say what it does and nothing else. They name no other phone: App
 * Review turns down an app that does.
 */
const IPHONE = Platform.OS === 'ios';

const LIGHTNING_FAQS: Faq[] = [
  {
    question: 'How do I get paid over Lightning?',
    answer: [
      'Connect a wallet with Nostr Wallet Connect, or add your Lightning address, under Account. When someone pays you, Sattle’s server asks that wallet or address for an invoice for the amount and shows it to them. They pay it from any Lightning wallet, and the sats land in yours. Nothing passes through Sattle.',
      'If you set up both, the connected wallet is used first.',
    ],
  },
  {
    question: 'Which wallets confirm a payment by themselves?',
    answer: [
      'Two kinds do. A wallet connected with Nostr Wallet Connect tells Sattle when the invoice is paid, because Sattle asks it. Alby Hub and Coinos have been used with Sattle this way. Primal, Zeus, LNbits, Minibits and Cashu.me make these connections too. Any wallet whose connection can create and check invoices works.',
      `A Lightning address confirms by itself when its provider gives a link Sattle can ask whether the invoice was paid (LUD-21). Checked ${WALLETS_CHECKED}: Alby, Blink, Cake Wallet, Coinos, Minibits, Speed, Stacker News and Zeus Pay give one. Wallet of Satoshi, Primal and Bitrefill don’t.`,
      'With an address that can’t, a payment is confirmed only by the payer’s payment proof, or when you mark it as settled. Nothing arrives on its own, however long you wait.',
    ],
  },
  {
    question: 'I paid, but Sattle still says it’s waiting. Why?',
    answer: [
      'The person you paid receives at a Lightning address whose provider can’t tell Sattle it was paid. Wallet of Satoshi is the usual one. Your sats reached them all the same, so don’t pay again, and don’t take the new invoice the sheet offers after 90 seconds.',
      'Ask them to open the debt and tap Mark as settled. If you paid from a pay link in a browser, that page also takes your payment proof: Already paid? Send your payment proof.',
    ],
  },
  {
    question: 'What is a payment proof?',
    answer: [
      'When a Lightning wallet pays an invoice, it gets back the secret the invoice was locked with, called the preimage: 64 letters and digits. It matches that invoice and no other, and nobody can make one up, so whoever holds it paid.',
      'Most wallets show it in the payment’s details. In Blink, open All transactions, then the payment. Sattle takes a proof on a pay link’s page, checks it against the invoice, and keeps it with the payment.',
    ],
  },
  {
    question: 'Why does the invoice stop after 90 seconds?',
    answer: [
      'A debt in rupees is paid in sats, so the server converts it at the bitcoin price of the moment and locks that rate for 90 seconds. The invoice is for that many sats. After that the price may have moved, so the sheet offers a new invoice at the new rate rather than let the old one be paid at a stale one. A group kept in bitcoin is owed in sats already, so there is nothing to convert; its invoice is good for the same 90 seconds.',
      'An invoice from a Lightning address may live longer than that at the provider. When the provider can report payments, one that lands after the countdown still counts, and Sattle watches for it for up to a day.',
    ],
  },
  {
    question: 'What does the wallet connection let Sattle do?',
    answer: [
      'The connection string you paste is a key to your wallet. Sattle’s server uses it for three things: to read what the connection allows, to create an invoice when someone pays you, and to check whether that invoice was paid. It has no code that spends.',
      'If the string also allows spending, Account warns you, because the server keeps the string and anyone who took it from there could spend with it. Make a connection in your wallet that allows only creating and checking invoices. Disconnect makes the server forget the string; delete the connection in your wallet as well to be sure.',
      'Requests travel through the Nostr relay named in the string, encrypted. The relay sees that a request was sent, not what it says.',
    ],
  },
  {
    question: 'Where does the exchange rate come from?',
    answer: [
      'From CoinGecko. If it doesn’t answer, from Blockchain.com, then Coinbase. If none of them answers, the last rate any of them gave is used. If there has never been one, the payment doesn’t go through, unless the server has been given a fixed rate to fall back on.',
      'Of the three, only Coinbase prices rials. Without it, the price is worked out from the one in dollars and what a dollar is worth that day.',
      'The rate is locked for 90 seconds when the invoice is made, and the sheet shows the sats before you pay.',
    ],
  },
  {
    question: 'Can I pay someone who hasn’t joined?',
    answer: [
      'Not through Sattle. Someone in the group may have typed a Lightning address for them, but a payment to it would prove nothing about who got the money, so Sattle doesn’t make invoices for it. Send them the group’s link to join; once they’re in and have set up a way to get paid, you can pay them here.',
      'If you paid them another way, you can mark the debt settled yourself.',
    ],
  },
];

const UPI_FAQS: Faq[] = [
  {
    question: 'How does paying by UPI work?',
    answer: [
      IPHONE
        ? 'The person you owe adds their UPI ID under Account. In a group kept in rupees, Pay by UPI then shows the UPI apps on your iPhone that Sattle can find: Google Pay, PhonePe, Paytm, CRED, BHIM, YONO SBI and Navi. Pick one and you pay there, from your bank account to theirs. CRED opens with their ID, the amount and a note filled in. The others don’t take a payment to a person from another app, so for those the UPI ID is copied, the app opens, and you paste it in and type the amount. With none of those apps on your iPhone, Open UPI app hands the payment to whichever UPI app your iPhone picks.'
        : 'The person you owe adds their UPI ID under Account. In a group kept in rupees, Pay by UPI then shows the UPI apps on your phone. Pick one and you pay there, from your bank account to theirs. CRED and Paytm open with their ID, the amount and a note filled in. Most other apps don’t take a payment to a person from another app, so for every other app the UPI ID is copied, the app opens, and you paste it in and type the amount. In a browser, the ID is there to copy and paste into your UPI app, with a QR code to scan from your phone.',
      'Sattle isn’t in the payment. No bank or UPI app tells anyone else that one person paid another, so the server never sees the money move.',
    ],
  },
  {
    question: 'How does Sattle know a UPI payment went through?',
    answer: IPHONE
      ? [
          'It doesn’t see it. It is told.',
          'A UPI app says nothing back to Sattle. When you return, the sheet asks Did the payment go through? Yes settles the debt on your word, with the reference your UPI app showed if you type it in. No records nothing.',
          'From a group’s shared page, without the app, I’ve paid settles the debt at once, marked as said on the link: that page has no login, so it can’t say who. If the money never arrived, the person owed can undo it in the app: open it in the group’s History.',
          'None of this is proof: it is your word. The reference is what lets anyone check the payment against a bank statement afterwards.',
        ]
      : [
          'It doesn’t see it. It is told, and who tells it depends on your device.',
          'On Android, an app that takes the link is opened in a way that lets it answer when it closes. It hands back one line: a status, its transaction ID, the bank’s approval reference, and the reference the link carried. Only a status of SUCCESS settles the debt, there and then, with those ids and the app’s name kept on the payment and shown in the group’s history. Pending, failed, or no answer at all, which some apps give, settles nothing: you can try again, or tap I’ve paid to settle it on your word. Every other app is opened plain, with nothing to answer, so when you come back the sheet asks whether it went through, and your yes settles it without a reference, with the app’s name kept.',
          'On an iPhone or in a browser, a UPI app says nothing back. When you return, the sheet asks Did the payment go through? Yes settles the debt on your word, with the reference your UPI app showed if you type it in. No records nothing.',
          'From a group’s shared page, without the app, I’ve paid settles the debt at once, marked as said on the link: that page has no login, so it can’t say who. If the money never arrived, the person owed can undo it in the app: open it in the group’s History.',
          'None of this is proof. On Android it is your UPI app’s word, passed on by your phone; otherwise your own. The ids and the reference are what let anyone check the payment against a bank statement afterwards.',
        ],
  },
  {
    question: 'Who sees my UPI ID?',
    answer: [
      'People who owe you right now. They are shown it when they choose to pay you. Their app reads it a little earlier, when they open the group or tap Pay or Options, so that paying by UPI opens without a wait, and holds it only while the app is open: it is never saved on their device. Also anyone holding a shared link to one of your groups, or to what you split with a friend, when they choose to pay you from it, unless you turn that off: under Account for all of them, or under a group’s Manage for that one. It isn’t in the member list.',
      'Many UPI IDs are a mobile number, and whoever sees the ID sees the number. Most UPI apps let you add an ID without one, like name@okhdfcbank, and Account warns when the one you type has a number in it.',
    ],
  },
  {
    question: 'Why do most UPI apps need the UPI ID pasted in?',
    answer: [
      'They refuse a payment that another app starts with a link to a personal UPI ID. NPCI, which runs UPI, told every payment app to refuse these from 1 April 2024 (circular OC/76A), to stop fraud through links sent around. The apps say something about a limit when they refuse, but it isn’t your limit: the same payment goes through when you type the ID in yourself.',
      IPHONE
        ? 'On an iPhone, CRED is the only one Sattle has seen take the link, so it is the only one sent it. For the others Sattle copies the UPI ID and opens the app, and you paste the ID into its search, pick the person, type the amount and pay. When you come back, Sattle asks whether it went through, and your yes settles it.'
        : 'So Sattle sends the link only to the apps it knows take it: on Android, CRED and Paytm, which open with everything filled in and tell Sattle how it went. For every other app, one Sattle hasn’t tried included, it copies the UPI ID and opens the app, and you paste the ID into its search, pick the person, type the amount and pay. When you come back, Sattle asks whether it went through, and your yes settles it.',
      'A QR code is treated differently: scanning one with the app’s camera is allowed, with no cap, which is why a browser shows one. A QR code opened from your photos is capped at ₹2,000 by the same rule.',
      'If an app refuses the link all the same, pay the ID shown on the screen by hand from it, then tap I’ve paid.',
    ],
  },
];

/** What's told of a scan: the record in bill/useBillScan.tsx. */
const SERVER_HEARS =
  'Sattle’s server gets the expense you save: its description, which starts as the name of the place, the total, who paid and what each person owes. It’s also told how many lines were read, and whether they added up, but never what they said.';
/** The camera's screen is bill/ScanCamera.tsx, and what's chosen comes from the phone's own pickers, which hand over that and no more. */
const SATTLE_SEES = 'The camera is used only while its screen is open, and Sattle gets only the photos and files you choose or share.';
/**
 * What finds the words, and what's told of it, is the phone's half of modules/bill-scanner. What they come to is
 * bill/readBill.ts, and what's saved is ui/ItemSplit's.
 */
const BILL_FAQS: Faq[] = [
  {
    question: 'How do I scan a bill?',
    answer: [
      'In a group kept in rupees, tap the camera beside Add people and take a photo of the bill. Photos and Files, beside the button that takes it, are for a photo or a PDF you have already. A bill too long for one photo can be chosen as several. Each thing on the bill becomes a line. Tap who had it, then Everyone had them for the rest. GST, a service charge and a discount are shared by what each person had.',
      `One can come from another app too: tap Share there and choose Sattle.${IPHONE ? ' Share them one at a time.' : ''}`,
      'When the food and the drinks come on two bills, choose photos of both together, or scan the second from Split by item and choose Add to them. Each keeps its own taxes, so whoever only ate pays none of the bar’s.',
      'What’s saved is the total and what each person owes, as for any other expense. The lines aren’t kept.',
    ],
  },
  {
    question: 'How does Sattle read a bill?',
    answer: [
      `On your phone, in two steps. First ${
        IPHONE ? 'the text reader built into your iPhone' : 'Google Play services, which is part of your phone,'
      } finds the words on the picture, and where each one is. Then Sattle puts them back in rows and works out what each is: an item and its price, GST, a service charge, a discount or the total.`,
      'It checks itself by adding up: the quantity times the price should come to the amount, and the items and charges to the total. So a digit that was misread can often be put right.',
      'Nothing is sent to a server or an AI service to be read.',
    ],
  },
  {
    question: 'What if it reads the bill wrong?',
    answer: [
      'It’s new, and sometimes it will: it can miss a line, or take one digit for another. A flat bill in good light is read best.',
      'The top of the page says whether the lines come to the bill’s own total, and by how much they don’t. Tap any name or price to change it. You can also add a line, take one off, or scan again with the camera there.',
    ],
  },
  {
    question: 'Does the photo of a bill leave my phone?',
    answer: IPHONE
      ? [
          'No. Your iPhone reads it, with no need of the internet, and the photo Sattle took, or its copy of what you chose or shared, is deleted once it has been read.',
          SATTLE_SEES,
          SERVER_HEARS,
        ]
      : [
          'No. Your phone reads it, and the photo Sattle took, or its copy of what you chose or shared, is deleted once it has been read.',
          SATTLE_SEES,
          SERVER_HEARS,
          'Google Play services finds the words, and Google isn’t sent the picture or what it says. It does hear that something was read: your phone’s make and model, how long it took, and whether it worked.',
          'The first time needs the internet, to fetch the text reader. After that it works without.',
        ],
  },
];

const markedFaqs = (kind: string, lightning: boolean): Faq[] => [
  {
    question: `How do I settle up in a ${kind} group?`,
    answer: [
      'Pay the person you owe however you both like: cash, a bank transfer, any payment app. Sattle keeps the count and moves no money. Then tap Settle on the debt, and Mark as settled. The balance moves at once.',
      lightning
        ? 'If the person you owe can be paid over Lightning, Settle also has Pay with Lightning. The debt is turned into sats at the bitcoin price of the moment, and it settles by itself.'
        : `Nothing in a ${kind} group settles by itself. A balance moves only when someone in the group marks a debt settled.`,
      'Anyone in the group can mark one, the person owed included, and the group’s history says who did.',
    ],
  },
];

const CONVERSION_FAQS: Faq[] = [
  {
    question: 'Can I add something paid for in another currency?',
    answer: [
      'Yes. Adding an expense, tap the currency sign beside the amount and pick what it was paid in, from the currencies you use. Type what the receipt says. It’s converted into the group’s currency, and that is what everyone owes.',
      'The rate is the one at the moment you add it, and it’s shown before you save. It’s kept with the expense, so what anyone owes doesn’t move afterwards. Rates come from Coinbase, or from ExchangeRate-API (exchangerate-api.com) when Coinbase can’t be reached. A bank or card may have charged a different one.',
    ],
  },
  {
    question: 'Can I pay a debt back in another currency?',
    answer: [
      'Yes. Where Mark as settled asks how much, tap the currency sign beside the amount and pick what you’re paying in, from the currencies you use. It shows what the debt comes to at today’s rate. Pay that however you like, then mark it settled.',
      'The debt goes down in the group’s own currency. What was paid and the rate are kept with it, in the group’s History.',
      'On a group’s link, Mark as paid asks the same way. Someone who takes UPI can be paid by it there whatever the group is kept in: the page turns the debt into rupees.',
    ],
  },
];

function groupFaqs({ lightning, upi }: PayWays, nostr: boolean): Faq[] {
  const pay = lightning && upi ? 'over Lightning or by UPI' : upi ? 'by UPI' : lightning ? 'over Lightning' : null;
  return [
    {
      question: 'What can someone with the group’s link do?',
      answer: [
        `A group has no link until someone in it makes one, from Add people on the group screen. Whoever opens it sees every expense, each person’s share, everyone’s name and who owes whom, and can ${
          pay ? `pay a debt ${pay}, or mark it as paid if they paid another way, like cash` : 'mark a debt as paid once they’ve paid it'
        }. A payment they say they made counts at once, marked as said on the link, and the person owed can undo it in the app if it never arrived. They can’t add or change anything else. They can join, or ask to, as the group chooses under Manage.`,
        'Anyone in the group can replace the link or turn it off. It can’t be guessed, but it can be forwarded.',
        'A pay link, opened from there for one debt, shows less: who owes whom, the group’s name, the amount and whether it’s paid.',
      ],
    },
    {
      question: 'How does joining a group work?',
      answer: [
        'From the group’s link, tap Join and pick your name, or add yourself if you’re not on the list. You’re in at once, as that name and with the balance on it.',
        'That name is the group’s. Your own is at the top of Account: tap it to change it, and your groups stay as they are.',
        ...(billScanner
          ? ['With someone from the group beside you, scan the link off their phone: they tap Add people, then Show QR code, and you tap Join with a link, or Use a link if you have no groups yet, then the camera there. The camera on a group’s screen takes it too.']
          : []),
        'You can pick your name again on another phone or browser, even once you’ve joined. Each one is you in the group, with the same balance, and they all stay in.',
        'A group can ask to look first, under Manage. Then picking a name is a request, not a place in the group: someone already in it has to let you in, and you both see the same four-digit code to check it’s really you. Until then you can do no more than anyone else holding the link.',
        'Once in, you see and can add to everything, like everyone else.',
      ],
    },
    ...(homeWidgets()
      ? [
          {
            question: 'Can I add an expense from my home screen?',
            answer: [
              `Yes, with a widget. Add expense opens a new expense${billScanner ? ', and Scan bill opens the camera' : ''}. If you’re in more than one group it could be for, Sattle asks which. Account, Widgets has how to add one.`,
            ],
          },
        ]
      : []),
    {
      question: 'What if I joined as the wrong person?',
      answer: [
        'In the group, open Manage, tap Not you? and pick who you are. What was spent and owed stays with each name, so there’s nothing to settle first. Whoever made the group doesn’t have this, since they never picked a name.',
        'From a link to what just two people share, it’s in the menu on your friend’s page instead, once whoever’s name it is has joined too.',
        'If someone else took your name, pick it on the list all the same, and ask them to do this. Until they do you’re both that person, and a payment to you can go to them.',
      ],
    },
    {
      question: 'How does Sattle know who’s the same friend?',
      answer: [
        'Friends lists each person once, however many groups you share. Someone who joined two groups from the same phone or browser is one person in both. When Sattle can’t tell, because two friends have the same name, it asks you. You can change that from the menu on a friend’s page, and nobody else sees what you say.',
      ],
    },
    {
      question: 'Who can mark a debt settled by hand?',
      answer: [
        'Anyone in the group, in the app: the person owed, the person paying, or someone else. Mark as settled records it with no proof asked, and it counts at once. On a debt you owe, it’s in the sheet that Pay, Options or Settle opens. On any other debt, and on one you owe someone who can’t be paid in Sattle yet, it’s under the debt, in the group’s Settle up tab. It asks how much was paid: all of it, unless you say part.',
        'Someone paying from the group’s link who paid another way, in cash or by UPI to a phone number, can tap Mark as paid there. It needs nothing set up by the person owed, only that they’ve joined, so they can undo it in the app if it never arrived. It counts at once too.',
        'Either way it shows in the group’s history as settled outside the app, with the name of whoever marked it, or as marked on a shared link.',
      ],
    },
    {
      question: 'Can I pay part of what I owe?',
      answer: [
        'Yes. The sheet that Pay, Options or Settle opens on a debt asks how much, and starts on all of it. Tap Part of it and type what you’re paying now: every way to pay under it is then for that much, and the rest stays owed until it’s paid too. Mark as settled asks the same, for part paid in cash, and so does each way to pay on a group’s shared page.',
      ],
    },
    {
      question: 'Can a payment be undone?',
      answer: [
        `Yes, one settled on someone’s word: marked as settled${upi ? ', paid by UPI' : ''}, or said on a shared link. Open it in the group’s History, or on your friend’s page, and tap Undo payment. What it paid is owed again. One that settled several groups at once is undone in all of them.`,
        'The person who paid can undo it, to take back a mistake, and so can the person owed, if the money never arrived, and whoever marked it, if that was someone else. Nobody else can.',
        ...(lightning ? ['A Lightning payment can’t be undone: the money has already moved, so the books would be wrong.'] : []),
        'A group’s history keeps both: the payment, struck through, and its undoing, with who did it and when.',
      ],
    },
    {
      question: 'What if I lose this phone?',
      answer: [
        `Your account is a name and a sign-in key that this device holds. There is no email, phone number or password to recover it with, so keep a copy of the key: under Account, Sign-in key, Copy sign-in key gives it to you, to keep in a password manager. On a new phone or browser, Other ways to sign in on the welcome screen, then I have a sign-in key, gets you back in, with all your groups.${
          nostr ? ' You can also link a Nostr key under Account, Nostr, and sign in with that instead.' : ''
        }`,
        'If you lose a phone that was signed in, replace the key from another device that is: the lost phone is signed out.',
        ...(nostr
          ? [
              'A group’s expenses and payments are also sent to Nostr relays, encrypted with the group’s backup key, which is under Manage. With that key, Restore a group reads them back and rebuilds the balances without Sattle’s server.',
            ]
          : []),
      ],
    },
  ];
}

export function FaqScreen({ onBack, ways }: FaqScreenProps) {
  useScreenView('FAQ');
  const s = useStyles();
  const nostr = useShowsNostr();
  const { uses } = useCurrencyPrefs();
  const marked = markedKind(uses);
  return (
    <Screen title="FAQ" onBack={onBack}>
      {ways.lightning && <Section title="Lightning" faqs={LIGHTNING_FAQS} />}
      {ways.upi && <Section title="UPI" faqs={UPI_FAQS} />}
      {marked && <Section title={currencyNames(uses).filter((o) => settledByMarking(o.value)).map((o) => o.label).join(' and ')} faqs={markedFaqs(marked, ways.lightning)} />}
      {uses.filter((c) => !isBitcoin(c)).length > 1 && <Section title="Paying in another currency" faqs={CONVERSION_FAQS} />}
      {uses.includes('INR') && scansBills('INR') && <Section title="Scanning a bill" faqs={BILL_FAQS} />}
      <Section title="Groups and your account" faqs={groupFaqs(ways, nostr)} />
      <Text style={s.footer}>Every answer says what Sattle does today. If that changes, this changes with it.</Text>
    </Screen>
  );
}

function Section({ title, faqs }: { title: string; faqs: Faq[] }) {
  return (
    <View>
      <SectionLabel>{title}</SectionLabel>
      <Card style={{ gap: space.md }}>
        {faqs.map((faq, i) => (
          <React.Fragment key={faq.question}>
            {i > 0 && <Divider />}
            <Question faq={faq} />
          </React.Fragment>
        ))}
      </Card>
    </View>
  );
}

/** One question, closed until tapped. */
function Question({ faq }: { faq: Faq }) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: space.xs }}>
      <Pressable
        onPress={() => {
          analytics.tap(faq.question, { control: 'faq', open: !open });
          setOpen(!open);
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        // A browser is told separately: react-native-web doesn't read accessibilityState.
        aria-expanded={open}
        style={s.question}
      >
        <Text style={s.q}>{faq.question}</Text>
        <Text style={s.mark}>{open ? '−' : '+'}</Text>
      </Pressable>
      {open &&
        faq.answer.map((paragraph) => (
          <Text key={paragraph} style={s.a}>
            {paragraph}
          </Text>
        ))}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  question: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  q: { ...type.label, color: color.ink, flex: 1 },
  mark: { ...type.label, color: color.inkMuted },
  a: { ...type.caption, color: color.inkMuted, lineHeight: 18 },
  footer: { ...type.caption, color: color.inkFaint, marginTop: space.sm },
}));
