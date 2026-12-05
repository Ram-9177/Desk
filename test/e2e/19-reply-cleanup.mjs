// End-to-end tests, part of test/e2e.mjs (run with npm test): reply cleanup.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, T, check, fails, q, sec } from './core.mjs';
import { SHORT, polish } from '../../src/lib/polish.ts';

export async function steps() {
  sec('Reply clean-up: prepared corrections only; names, capitals and codes are never touched');
  {
    const P = x => polish(x).text,
      same = (...xs) =>
        xs.filter(x => {
          const o = P(x),
            base = o.replace(/\.$/, '');
          return base !== x && base !== x[0].toUpperCase() + x.slice(1);
        });
    const never = [
        ...new Set(
          fs
            .readFileSync(path.join(ROOT, 'tools/never-touch.txt'), 'utf8')
            .split(/\s+/)
            .filter(Boolean)
            .map(w => w.toLowerCase()),
        ),
      ],
      L = x => P(x).toLowerCase();
    const hurt = never.filter(
      w =>
        !L(`we spoke to ${w} today`).includes(` ${w} `) ||
        !L(`${w} will come today`).startsWith(`${w} `) ||
        !L(`informed Dr. ${w} and Mr. ${w}`).includes(`dr. ${w} and mr. ${w}`) ||
        !L(`${w} sir informed`).startsWith(`${w} sir`) ||
        !L(`PLEASE CONTACT ${w.toUpperCase()} IN THE OFFICE`).includes(` ${w} `),
    );
    check(
      `${never.length} names, places, brands and campus terms come out as typed: in small letters, at the start of a sentence, after Dr./Mr., before “sir”, in capitals`,
      never.length > 2500 && !hurt.length,
      hurt.slice(0, 12).join(', '),
    );
    const typos = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'lib', 'typos.json'), 'utf8'));
    check(
      'the two correction lists hold no name or term, and no slip shorter than 6 letters',
      !never.some(w => Object.hasOwn(SHORT, w) || Object.hasOwn(typos, w)) && Object.keys(typos).every(k => k.length >= 6) && Object.keys(typos).length > 5000,
    );
    check(
      'people and brands stay themselves (these became China, Mannish, Satay, Hedge, Moron and worse)',
      !same(
        'Chinna will clean the room today',
        'spoke to satya and manish, hegde sir also informed',
        'Omron BP monitor is not working, we will replace it',
        'niger seeds chutney served today',
        'meet brian sir or christina madam in accounts',
        'Uppal bus will come late',
        'Imprest amount released to hostel office',
        'Wen Li seminar on AI',
        'Ty BPT students: lab at 9',
      ).length,
      same(
        'Chinna will clean the room today',
        'spoke to satya and manish, hegde sir also informed',
        'Omron BP monitor is not working, we will replace it',
        'niger seeds chutney served today',
      )
        .map(P)
        .join(' | '),
    );
    check(
      'a note in capitals stays in capitals (names, initials and codes keep theirs); its words are still corrected',
      P('SPOKE TO RAVI KUMAR SIR. UPS AND TV REPAIRED IN R BLOCK ROOM 12B. CONTACT IT TEAM OR VC OFFICE') ===
        'SPOKE TO RAVI KUMAR SIR. UPS AND TV REPAIRED IN R BLOCK ROOM 12B. CONTACT IT TEAM OR VC OFFICE.' &&
        P('INFORMED R SURESH GARU AND U RAMESH') === 'INFORMED R SURESH GARU AND U RAMESH.' &&
        P('PLS WAIT TOMMOROW WE WIL FIX THE PROBLAM') === 'PLEASE WAIT TOMORROW WE WILL FIX THE PROBLEM.',
      P('PLS WAIT TOMMOROW WE WIL FIX THE PROBLAM'),
    );
    check(
      '“r” and “u” are “are” and “you” only where the sentence shows it; initials and abbreviations are left',
      P('informed r suresh garu') === 'Informed r suresh garu.' &&
        P('w.r.t. your ticket, work is in progress') === 'w.r.t. your ticket, work is in progress.' &&
        P('r/o Guntur, c/o warden, u/s 10') === 'r/o Guntur, c/o warden, u/s 10.' &&
        P('in which block r u staying') === 'In which block are you staying.' &&
        P('fans r working, thank u priya') === 'Fans are working, thank you priya.' &&
        P('we r coming now, u r requested to wait') === 'We are coming now, you are requested to wait.',
      [P('in which block r u staying'), P('fans r working, thank u priya')].join(' | '),
    );
    check(
      'short forms with another meaning on a campus are left where they mean that',
      P('room b4 fan capacitor changed') === 'Room b4 fan capacitor changed.' &&
        P('collect key b4 8pm') === 'Collect key before 8pm.' &&
        P('apply pl for 2 days') === 'Apply pl for 2 days.' &&
        P('pl. collect from counter 2') === 'Please collect from counter 2.' &&
        P('til laddu and gud served for sankranti') === 'Til laddu and gud served for sankranti.' &&
        P('see pg 12 of the manual') === 'See pg 12 of the manual.' &&
        P('hv panel maintenance on sunday') === 'HV panel maintenance on sunday.',
      [P('collect key b4 8pm'), P('pl. collect from counter 2'), P('hv panel maintenance on sunday')].join(' | '),
    );
    check(
      'abbreviations with a full stop do not break the sentence',
      P('It will take approx. 2 days') === 'It will take approximately 2 days.' &&
        P('sent to dept. for approval') === 'Sent to department for approval.' &&
        P('accounts dept. will call you') === 'Accounts dept. will call you.' &&
        P('office is open from 10 a.m. to 5 p.m. on working days') === 'Office is open from 10 a.m. to 5 p.m. on working days.' &&
        P('B.Tech and M.Sc students can collect') === 'B.Tech and M.Sc students can collect.' &&
        P('e.g. id card, fee receipt etc. are required') === 'e.g. ID card, fee receipt etc. are required.' &&
        P('the no. of chairs is 40. Rs. five hundred paid') === 'The no. of chairs is 40. Rs. five hundred paid.',
      P('the no. of chairs is 40. Rs. five hundred paid'),
    );
    check(
      'passwords, user names, network names, addresses and file names are never changed, and a password gets no full stop',
      P('connect to smru-wifi with password smru@123') === 'Connect to smru-wifi with password smru@123' &&
        P('ur password is welcom@123 and username is erp_student') === 'Your password is welcom@123 and username is erp_student' &&
        P('Your MAC a4:5e:60:c1:22:9f is registered') === 'Your MAC a4:5e:60:c1:22:9f is registered.' &&
        P('pay at smru.edu.in/erp/login or bit.ly/smru-info') === 'Pay at smru.edu.in/erp/login or bit.ly/smru-info' &&
        P('download form.pdf from drive.google.com/file/d/1AbCdEf') === 'Download form.pdf from drive.google.com/file/d/1AbCdEf' &&
        P('roll no 23BPT014, mail ravi@smru') === 'Roll no 23BPT014, mail ravi@smru',
      [P('ur password is welcom@123 and username is erp_student'), P('pay at smru.edu.in/erp/login or bit.ly/smru-info')].join(' | '),
    );
    check(
      'a letter next to “block”, “room”, “wing” is a place only where it can be nothing else',
      P('pls come to lab u can collect ur id card') === 'Please come to lab you can collect your ID card.' &&
        P('cleaning done in 2nd floor n 3rd floor') === 'Cleaning done in 2nd floor n 3rd floor.' &&
        P('we gave the hall a 2nd coat of paint') === 'We gave the hall a 2nd coat of paint.' &&
        P('plug point in room r 12 and c wing repaired') === 'Plug point in room R 12 and C wing repaired.',
      P('plug point in room r 12 and c wing repaired'),
    );
    check(
      'smileys, product names, a signature and a missing space',
      P('thanks :) will do') === 'Thanks :) will do.' &&
        P('iPhone charger issue. ePass scholarship status is pending') === 'iPhone charger issue. ePass scholarship status is pending.' &&
        P('Thanks & Regards,\nSuresh Kumar\nElectrician\n98480 12345') === 'Thanks & Regards,\nSuresh Kumar\nElectrician\n98480 12345' &&
        P('work is done.please check') === 'Work is done. Please check.' &&
        P('- tap changed\n- flush repaired') === '- Tap changed.\n- Flush repaired.' &&
        P('at 5 : 30 pm the bus starts') === 'At 5:30 pm the bus starts.',
      [P('work is done.please check'), P('- tap changed\n- flush repaired')].join(' | '),
    );
    // the second review of the clean-up
    check(
      'a user name, a number or a file name with a dot inside is not cut in two; a missing space is put in only before a word sentences start with',
      P('ur user id is sai.kiran, roll.no 14, pls send error.log today') === 'Your user ID is sai.kiran, roll.no 14, please send error.log today.' &&
        P('login with priya.reddy as username') === 'Login with priya.reddy as username.' &&
        P('fan repaired.pls check') === 'Fan repaired. Please check.' &&
        P('work done.we will close the ticket') === 'Work done. We will close the ticket.' &&
        polish('fan repaired.pls check').changes.some(c => c.from === 'repaired.pls' && c.to === 'repaired. pls'),
      [P('ur user id is sai.kiran, roll.no 14, pls send error.log today'), P('fan repaired.pls check')].join(' | '),
    );
    check(
      'a short form typed with its own dot is written out only where the next word settles what the dot is',
      P('it will take 2 hrs. pls wait') === 'It will take 2 hours. Please wait.' &&
        P('we got approval from dept. now work will start') === 'We got approval from department. Now work will start.' &&
        P('total cost approx. Rs 4,200') === 'Total cost approximately Rs 4,200.' &&
        P('balance amt. Rs 15,000 to be paid') === 'Balance amount Rs 15,000 to be paid.' &&
        P('send it to dept. HOD for sign') === 'Send it to dept. HOD for sign.' &&
        P('pls pay the balance amt. receipt will be given') === 'Please pay the balance amt. receipt will be given.',
      [P('it will take 2 hrs. pls wait'), P('total cost approx. Rs 4,200'), P('pls pay the balance amt. receipt will be given')].join(' | '),
    );
    check(
      'after “pm.”, “no.” or a month a new sentence gets its capital; “1 dec. to 5 dec. in” does not',
      P('technician will come at 4 pm. pls be in the room') === 'Technician will come at 4 pm. Please be in the room.' &&
        P('is the fan working? no. we will check again') === 'Is the fan working? No. We will check again.' &&
        P('exams from 1 dec. to 5 dec. in block c') === 'Exams from 1 dec. to 5 dec. in block C.' &&
        P('office is open mon. to fri. only') === 'Office is open mon. to fri. only.' &&
        P('convocation is on 20th dec. register online b4 5th dec') === 'Convocation is on 20th dec. Register online before 5th dec.',
      [P('technician will come at 4 pm. pls be in the room'), P('exams from 1 dec. to 5 dec. in block c')].join(' | '),
    );
    check(
      'short forms with two meanings follow the words around them',
      P('pls fwd this to accounts') === 'Please forward this to accounts.' &&
        P('we fwd ur request to HOD') === 'We forwarded your request to HOD.' &&
        P('mee complaint ni warden ki fwd chesamu') === 'Mee complaint ni warden ki fwd chesamu.' &&
        P('10 pc chairs issued') === '10 pc chairs issued.' &&
        P('ur pc is repaired') === 'Your PC is repaired.' &&
        P('many ups and downs in voltage') === 'Many ups and downs in voltage.' &&
        P('pls share ur bank ac no') === 'Please share your bank account no.' &&
        P('refund will be credited to ur ac') === 'Refund will be credited to your ac.' &&
        P('ur ac is not cooling') === 'Your AC is not cooling.' &&
        P('cabin b4 is allotted to new faculty') === 'Cabin b4 is allotted to new faculty.' &&
        P('ur seat no is b4 in exam hall') === 'Your seat no is b4 in exam hall.' &&
        P('return books b4 sem end') === 'Return books before sem end.' &&
        P('2day leave sanctioned for u') === '2day leave sanctioned for you.' &&
        P('will come 2day evening') === 'Will come today evening.' &&
        P('pl balance is 4 days') === 'Pl balance is 4 days.' &&
        P('pl send the form') === 'Please send the form.' &&
        P('see pg no 14 of prospectus') === 'See pg no 14 of prospectus.',
      [P('pls fwd this to accounts'), P('pls share ur bank ac no'), P('return books b4 sem end'), P('pl balance is 4 days')].join(' | '),
    );
    check(
      'chat words at the start of a sentence are not turned into abbreviations; a single letter is a block only where it cannot be a word',
      P('bt we tried 2 times') === 'Bt we tried 2 times.' &&
        P('jst now completed') === 'Just now completed.' &&
        P('can u block my old id card') === 'Can you block my old ID card.' &&
        P('pls c class timetable on notice board') === 'Please c class timetable on notice board.' &&
        P('shift to r block') === 'Shift to R block.',
      [P('bt we tried 2 times'), P('can u block my old id card')].join(' | '),
    );
    check(
      'a note in capitals gets its corrections in capitals',
      P('ELECTRICIAN WILL COME 2DAY EVENING') === 'ELECTRICIAN WILL COME TODAY EVENING.' &&
        P('IM INJECTION GIVEN TO STUDENT') === 'IM INJECTION GIVEN TO STUDENT.' &&
        P('IVE CHECKED ON WENSDAY, PLS WAIT') === "I'VE CHECKED ON WEDNESDAY, PLEASE WAIT.",
      P('IVE CHECKED ON WENSDAY, PLS WAIT'),
    );
    check(
      'a “thank you” line gets its capital; the lines after it are tidied when they are sentences and left alone when they are a signature',
      P('fan repaired\nthank you\nalso pls close the ticket. we wil not come again') ===
        'Fan repaired.\nThank you\nAlso please close the ticket. We will not come again.' &&
        P('work done\nregards\nravi kumar\nelectrical team') === 'Work done.\nRegards\nravi kumar\nelectrical team',
      P('fan repaired\nthank you\nalso pls close the ticket. we wil not come again'),
    );
    check(
      '“r” and “u” are settled from the corrected neighbour, in one go',
      P('fans r wrking now') === 'Fans are working now.' &&
        P('u chk and confirm') === 'You check and confirm.' &&
        P(P('fans r wrking now')) === P('fans r wrking now'),
      P('fans r wrking now'),
    );
    check(
      'a password, an OTP, an address or a network name at the end gets no full stop; ordinary endings still do; a menu path keeps its short forms',
      P('new password is Welcome123') === 'New password is Welcome123' &&
        P('gateway is 10.10.4.1') === 'Gateway is 10.10.4.1' &&
        P('connect to smru-wifi') === 'Connect to smru-wifi' &&
        P('ur otp is 4521') === 'Your OTP is 4521' &&
        P('key is missing') === 'Key is missing.' &&
        P('come at 5pm') === 'Come at 5pm.' &&
        P('student is in ip ward, bed 4') === 'Student is in IP ward, bed 4.' &&
        P('go to admin/info page in erp') === 'Go to admin/info page in ERP.' &&
        P('fan/lihgt repaired') === 'fan/light repaired.',
      [P('new password is Welcome123'), P('key is missing'), P('go to admin/info page in erp')].join(' | '),
    );
    const all = [
      'tubelight choke is damged we orderd new one wil fix by tommorow plz wait',
      'Recieved ur complaint, techncian wil come',
      'ac in hod cabin servicd. filtr cleaned',
      'Thanks & Regards,\nSuresh Kumar',
      'pl. collect from counter 2',
      'in which block r u staying',
    ];
    check(
      'running it twice changes nothing more; odd input is handled',
      all.every(x => P(P(x)) === P(x)) &&
        P('Recieved ur complaint, techncian wil come') === 'Received your complaint, technician will come.' &&
        P(null) === '' &&
        P('a\u0000b c') === 'Ab c.' &&
        P('   ') === '',
      all.filter(x => P(P(x)) !== P(x)).join(' | '),
    );
    const ptk = (
      await q(
        "SELECT t.id FROM tickets t JOIN services s ON s.id=t.service_id WHERE s.code='ELEC' AND t.status IN ('open','in_progress') ORDER BY t.created_at LIMIT 1",
      )
    )[0];
    await fails(
      'a note that is not text is refused (not turned into “[object Object]”)',
      `/tickets/${ptk.id}/notes`,
      { token: T.pavan, method: 'POST', body: { body: { a: 1 } } },
      400,
    );
    await fails('…in the preview too', `/tickets/${ptk.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'note', note: ['pls', 'chk'] } }, 400);
  }
}
