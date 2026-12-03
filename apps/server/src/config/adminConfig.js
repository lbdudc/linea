import User from '../model/entities/user.js';
import { hostOf, usernameOn } from '../model/git/hosts.js';

const nameOf = (user) => `${hostOf(user)}:${usernameOn(user, hostOf(user)) ?? user.username}`;

export const listAccounts = async () => (await User.find().lean()).map((user) => ({ id: String(user._id), name: nameOf(user), admin: Boolean(user.admin) }));

export const exportAdmins = async () => (await listAccounts()).filter((account) => account.admin).map((account) => account.name).sort();
