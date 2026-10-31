import { App } from './main';
import { createIrcClient } from '../core/ircClient';

void new App(createIrcClient).start();
